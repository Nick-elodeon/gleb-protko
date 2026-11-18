/**
 * Ad Library, manual mode (M5-4): until the API is available (identity verification + token), the screen shows a link into the library UI
 * for every competitor and a form «добавить наблюдение». The panel does not log in, scrape or open the library itself.
 */
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { UserError } from "@/lib/crm/errors";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { putObject } from "@/lib/storage";
import { ymd } from "@/lib/time";
import { getCompetitor } from "../store";

/** A link into the official library for a competitor: by page id when known, otherwise by name. */
export function libraryLink(c: { name: string }, pageId?: string | null): string {
  const base = "https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=LV&media_type=all";
  return pageId ? `${base}&view_all_page_id=${encodeURIComponent(pageId)}&search_type=page` : `${base}&q=${encodeURIComponent(c.name)}&search_type=keyword_unordered`;
}

export type ManualObservation = { competitorId: string; text?: string; title?: string; url?: string; seenOn?: string; note?: string };

export async function addObservation(business: Business, i: ManualObservation, actor: Actor, now = new Date()) {
  const comp = await getCompetitor(business, i.competitorId);
  const person = comp.kind === "person";
  const url = (i.url ?? "").trim();
  if (url && !/^https:\/\/(www\.)?(facebook|fb)\.com\//i.test(url) && !/^https:\/\/(adstransparency\.google\.com|www\.instagram\.com)\//i.test(url)) throw new UserError("Ссылка: на страницу библиотеки рекламы Meta, Google Ads Transparency Center или Instagram.");
  const text = person ? "" : (i.text ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, 2000);
  if (!url && !text) throw new UserError("Вставьте ссылку на объявление или его текст.");
  const seen = i.seenOn && /^\d{4}-\d{2}-\d{2}$/.test(i.seenOn) ? i.seenOn : ymd(now);
  const externalId = `manual:${createHash("sha1").update(`${comp.id}|${url}|${text}`).digest("hex").slice(0, 20)}`;
  const platform = /adstransparency\.google\.com/i.test(url) ? ("google_transparency" as const) : ("meta" as const);
  return withTx(async (tx) => {
    const [row] = await tx.insert(schema.adLibraryItems).values({ business, platform, competitorId: comp.id, externalId, source: "manual", firstSeen: seen, lastSeen: seen, textUntrusted: text, title: person ? "" : (i.title ?? "").slice(0, 300), snapshotUrl: url, pageName: person ? "" : comp.name, note: (i.note ?? "").slice(0, 500), createdBy: actor.kind === "user" ? actor.id ?? null : null })
      .onConflictDoUpdate({ target: [schema.adLibraryItems.business, schema.adLibraryItems.platform, schema.adLibraryItems.externalId], set: { lastSeen: seen } }).returning();
    await mutate(tx, { entityType: "ad_library_item", entityId: row.id, action: "create", actor, changes: { competitor: [null, comp.name], source: [null, "manual"] } });
    return row;
  });
}

/** A thumbnail is kept only after a person confirmed «на картинке нет людей» (`13` P2-10: until the face detector exists, text and link only). Deleted after 90 days. */
export const THUMB_DAYS = 90;
export async function attachThumbnail(business: Business, itemId: string, bytes: Buffer, o: { noPeopleConfirmed: boolean; actor: Actor; now?: Date }): Promise<void> {
  const I = schema.adLibraryItems;
  const [it] = await db().select().from(I).where(and(eq(I.id, itemId), eq(I.business, business)));
  if (!it) throw new UserError("Объявление не найдено.", 422);
  if (!o.noPeopleConfirmed) throw new UserError("Миниатюру можно сохранить только после подтверждения «на картинке нет людей». Иначе храним только ссылку.", 422);
  const comp = it.competitorId ? await getCompetitor(business, it.competitorId) : null;
  if (comp?.kind === "person") throw new UserError("У этого конкурента (частное лицо) храним только ссылку.", 422);
  if (bytes.length > 600_000) throw new UserError("Миниатюра больше 600 КБ.", 422);
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8, png = bytes.subarray(0, 4).toString("hex") === "89504e47", webp = bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
  if (!jpeg && !png && !webp) throw new UserError("Нужна картинка JPEG, PNG или WebP.", 422);
  const now = o.now ?? new Date();
  const key = `adlib-thumb/${ymd(now).slice(0, 7)}/${itemId}.${jpeg ? "jpg" : png ? "png" : "webp"}`;
  await putObject(key, bytes, jpeg ? "image/jpeg" : png ? "image/png" : "image/webp");
  await withTx(async (tx) => {
    await tx.update(I).set({ mediaKey: key, mediaExpiresAt: new Date(now.getTime() + THUMB_DAYS * 86_400_000) }).where(eq(I.id, itemId));
    await mutate(tx, { entityType: "ad_library_item", entityId: itemId, action: "update", actor: o.actor, changes: { thumbnail: [null, "stored 90 days, no people confirmed"] } });
  });
}
