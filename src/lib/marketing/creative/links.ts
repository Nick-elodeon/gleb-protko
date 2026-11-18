/**
 * Связь «объявление ↔ креатив» (M3-8, MARKETING-PLAN J.2): sources by priority studio > manual > name_parse > hash_match. A lower
 * source never overwrites a higher one; a hash match counts only after a person confirms it (M3-6). Tags from the ad name are written
 * with `set_by = name` and never overwrite tags a person set.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business, CreativeLinkSource } from "@/lib/db/schema";
import { parseAdName } from "./name-parse";

export const LINK_PRIORITY: Record<CreativeLinkSource, number> = { studio: 4, manual: 3, name_parse: 2, hash_match: 1 };

export type LinkInput = { platform: "meta" | "google"; adExternalId: string; business: Business | null; source: CreativeLinkSource; conceptId?: string | null; postId?: string | null; materialIds?: string[]; confirmedBy?: string | null };

/** Insert or upgrade a link; returns false when an existing link has a higher priority (nothing changes). */
export async function upsertLink(i: LinkInput): Promise<boolean> {
  const L = schema.adCreativeLinks;
  const [cur] = await db().select().from(L).where(and(eq(L.platform, i.platform), eq(L.adExternalId, i.adExternalId)));
  if (cur && LINK_PRIORITY[cur.linkSource] > LINK_PRIORITY[i.source]) return false;
  // an unconfirmed hash match never replaces anything
  if (cur && i.source === "hash_match" && !i.confirmedBy) return false;
  const row = {
    platform: i.platform, adExternalId: i.adExternalId, business: i.business, linkSource: i.source, conceptId: i.conceptId ?? cur?.conceptId ?? null, postId: i.postId ?? cur?.postId ?? null,
    materialIds: i.materialIds ?? cur?.materialIds ?? [], confirmedBy: i.confirmedBy ?? null, confirmedAt: i.confirmedBy ? new Date() : null,
  };
  await db().insert(L).values(row).onConflictDoUpdate({ target: [L.platform, L.adExternalId], set: row });
  return true;
}

/** Parse the names of the business's ads into links and starting tags (09 §5.5). Returns how many ads got a link. */
export async function syncNameLinks(business: Business): Promise<number> {
  const ads = await db().select().from(schema.adsObjects).where(and(eq(schema.adsObjects.business, business), eq(schema.adsObjects.level, "ad"), isNull(schema.adsObjects.removedAt)));
  let n = 0;
  for (const ad of ads) {
    const p = parseAdName(ad.name);
    if (!p || p.business !== business) continue;
    const ok = await upsertLink({ platform: ad.platform, adExternalId: ad.externalId, business, source: "name_parse" });
    const [link] = await db().select().from(schema.adCreativeLinks).where(and(eq(schema.adCreativeLinks.platform, ad.platform), eq(schema.adCreativeLinks.adExternalId, ad.externalId)));
    if (!link) continue;
    if (ok) n++;
    const T = schema.creativeTags;
    const [tag] = await db().select().from(T).where(eq(T.adCreativeLinkId, link.id));
    if (tag && tag.setBy !== "name") continue; // a person's tags win
    const values = { business, adCreativeLinkId: link.id, angle: p.angle, format: p.format, lengthBucket: p.lengthBucket, hookType: p.hookType, character: p.character, langText: p.lang, version: p.version, setBy: "name" as const, updatedAt: new Date() };
    if (tag) await db().update(T).set(values).where(eq(T.id, tag.id)); else await db().insert(T).values(values);
  }
  return n;
}

/** A person tags a creative (manual source): link + tags with `set_by = human`. */
export async function tagByHand(business: Business, platform: "meta" | "google", adExternalId: string, tags: Partial<Record<"angle" | "format" | "hookType" | "character" | "langText" | "offer", string>>, userId: string): Promise<void> {
  await upsertLink({ platform, adExternalId, business, source: "manual", confirmedBy: userId });
  const [link] = await db().select().from(schema.adCreativeLinks).where(and(eq(schema.adCreativeLinks.platform, platform), eq(schema.adCreativeLinks.adExternalId, adExternalId)));
  const T = schema.creativeTags;
  const [tag] = await db().select().from(T).where(eq(T.adCreativeLinkId, link.id));
  const values = { business, adCreativeLinkId: link.id, ...tags, setBy: "human" as const, updatedAt: new Date() };
  if (tag) await db().update(T).set(values).where(eq(T.id, tag.id)); else await db().insert(T).values(values);
}
