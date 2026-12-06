/**
 * Бесплатная музыка для роликов из открытого каталога Openverse (решение владельца 06.12.2026): только лицензии, которые
 * разрешают коммерческое использование и правку — CC0 и CC BY. Для CC BY в подпись поста добавляется автор (`credit`).
 * Трек скачивается в библиотеку музыки бизнеса как обычный; дальше монтаж и экспорт работают с ним как с загруженным.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { HttpError } from "@/lib/auth";
import { attachmentKey } from "@/lib/files/keys";
import { putObject } from "@/lib/storage";
import type { Business } from "@/lib/db/schema";
import { MUSIC_LIMITS, sniffAudio, cleanName } from "./music-library";

const API = "https://api.openverse.org/v1/audio/";
const OK_LICENSES = new Set(["cc0", "by"]);

export type OpenTrack = {
  id: string; title: string; creator: string; license: string; licenseVersion: string; durationSec: number | null;
  url: string; landing: string; source: string; tags: string[];
};

type Raw = {
  id: string; title?: string; creator?: string; license?: string; license_version?: string; duration?: number | null; url?: string;
  foreign_landing_url?: string; source?: string; tags?: Array<{ name?: string }>; category?: string;
};

const view = (r: Raw): OpenTrack => ({
  id: r.id, title: (r.title ?? "Без названия").slice(0, 120), creator: (r.creator ?? "").slice(0, 120), license: (r.license ?? "").toLowerCase(),
  licenseVersion: r.license_version ?? "", durationSec: r.duration ? Math.round(r.duration / 1000) : null, url: r.url ?? "",
  landing: r.foreign_landing_url ?? "", source: r.source ?? "", tags: (r.tags ?? []).map((t) => t.name ?? "").filter(Boolean).slice(0, 8),
});

/** The attribution text a CC BY track needs (CC0 needs none, it is still named for honesty only when asked). */
export function creditOf(t: Pick<OpenTrack, "title" | "creator" | "license" | "licenseVersion">): string | null {
  if (t.license !== "by") return null;
  return `Music: «${t.title}» — ${t.creator || "unknown"} (CC BY ${t.licenseVersion || "4.0"})`.slice(0, 200);
}

async function get(url: string, timeoutMs = 15_000): Promise<Response> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try { return await fetch(url, { signal: ctl.signal, headers: { "user-agent": "GlebProtko/1.0 (panel; music search)" } }); }
  finally { clearTimeout(t); }
}

/** Music only, CC0 / CC BY, 30 s – 10 min. */
export async function searchOpenverse(q: string, o: { pageSize?: number } = {}): Promise<OpenTrack[]> {
  const p = new URLSearchParams({ q: q.trim().slice(0, 100) || "background", license: "cc0,by", category: "music", page_size: String(o.pageSize ?? 20), mature: "false" });
  const r = await get(`${API}?${p}`).catch(() => null);
  if (!r?.ok) throw new HttpError(502, "Каталог музыки сейчас не отвечает. Попробуйте позже.");
  const j = (await r.json()) as { results?: Raw[] };
  return (j.results ?? []).map(view).filter((t) => OK_LICENSES.has(t.license) && t.url && (t.durationSec === null || (t.durationSec >= 30 && t.durationSec <= 600)));
}

/** The audio of a catalogue track for listening (by id only: the URL is taken from the catalogue, never from the request). */
export async function previewOpenverse(id: string): Promise<{ body: ArrayBuffer; mime: string }> {
  const r = await get(`${API}${id}/`).catch(() => null);
  if (!r?.ok) throw new HttpError(404, "Трек каталога не найден.");
  const t = view((await r.json()) as Raw);
  if (!OK_LICENSES.has(t.license) || !/^https:\/\//u.test(t.url)) throw new HttpError(404, "Трек каталога не найден.");
  const a = await get(t.url, 60_000).catch(() => null);
  if (!a?.ok) throw new HttpError(502, "Не удалось загрузить трек.");
  const body = await a.arrayBuffer();
  if (body.byteLength > MUSIC_LIMITS.maxBytes) throw new HttpError(413, "Трек больше 30 МБ.");
  return { body, mime: sniffAudio(new Uint8Array(body))?.mime ?? "audio/mpeg" };
}

/** Mood words for the search from the brand and the task (ru/lv words → English tags of the catalogue). */
export function moodQuery(business: Business, request: string): string {
  const r = request.toLowerCase();
  if (/динам|энерг|бодр|спорт|трен|enerģ|dinam/u.test(r)) return "energetic upbeat electronic";
  if (/спокой|релакс|расслаб|медит|тиш|mierīg|relax/u.test(r)) return "calm ambient relaxing";
  if (/отзыв|история|эмоц|atsauksm/u.test(r)) return "inspiring cinematic";
  return business === "polar" ? "chill electronic ambient" : "warm acoustic background";
}

/** Downloads a catalogue track into the business's music library (once per track); returns the library track. */
export async function importOpenverse(business: Business, id: string, userId: string | null): Promise<{ id: string; name: string; credit: string | null }> {
  if (!/^[0-9a-f-]{36}$/iu.test(id)) throw new HttpError(400, "Неверный трек каталога.");
  const T = schema.musicTracks;
  const [have] = await db().select({ id: T.id, name: T.name, credit: T.credit }).from(T)
    .where(and(eq(T.business, business), eq(T.source, "openverse"), eq(T.sourceId, id), isNull(T.deletedAt))).limit(1);
  if (have) return have;
  const r = await get(`${API}${id}/`).catch(() => null);
  if (!r?.ok) throw new HttpError(404, "Трек каталога не найден.");
  const t = view((await r.json()) as Raw);
  if (!OK_LICENSES.has(t.license)) throw new HttpError(422, "У этого трека лицензия не разрешает коммерческое использование.");
  const a = await get(t.url, 60_000).catch(() => null);
  if (!a?.ok) throw new HttpError(502, "Не удалось скачать трек. Попробуйте другой.");
  const len = Number(a.headers.get("content-length") ?? 0);
  if (len > MUSIC_LIMITS.maxBytes) throw new HttpError(413, "Трек больше 30 МБ.");
  const data = Buffer.from(await a.arrayBuffer());
  if (data.length > MUSIC_LIMITS.maxBytes) throw new HttpError(413, "Трек больше 30 МБ.");
  const kind = sniffAudio(data);
  if (!kind) throw new HttpError(422, "Файл трека не похож на аудио. Попробуйте другой.");
  const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(T).where(and(eq(T.business, business), isNull(T.deletedAt)));
  if (n >= MUSIC_LIMITS.maxPerBusiness) throw new HttpError(422, `В библиотеке уже ${n} треков (максимум ${MUSIC_LIMITS.maxPerBusiness}). Удалите ненужные.`);
  const key = attachmentKey(kind.ext);
  await putObject(key, data, kind.mime);
  const name = cleanName(`${t.title}${t.creator ? ` — ${t.creator}` : ""}`) || "Трек";
  const credit = creditOf(t);
  const [asset] = await db().insert(schema.assets).values({
    kind: "audio", storageKey: key, mime: kind.mime, bytes: data.length, durationSec: t.durationSec, source: "web",
    originalName: `${name.slice(0, 100)}.${kind.ext}`.replace(/[^\p{L}\p{N}._ -]/gu, "_"), dataClass: "C2", visibility: "private", createdBy: userId,
  }).returning({ id: schema.assets.id });
  const [row] = await db().insert(T).values({
    business, assetId: asset!.id, name, tags: ["каталог", t.license === "cc0" ? "CC0" : "CC BY", ...t.tags.slice(0, 4)].map((x) => x.slice(0, MUSIC_LIMITS.maxTagLen)),
    durationSec: t.durationSec, bytes: data.length, mime: kind.mime, isDefault: false, uploadedBy: userId, source: "openverse", sourceId: t.id, credit,
  }).returning({ id: T.id, name: T.name, credit: T.credit });
  return row!;
}

/** For a new montage without a track of its own: the first fitting catalogue track by the mood of the task (null when the catalogue is down). */
export async function autoTrack(business: Business, request: string, userId: string | null): Promise<{ id: string; name: string; credit: string | null } | null> {
  try {
    // Openverse matches all words of a query: a three-word mood finds nothing, so each word is asked on its own
    const words = [...moodQuery(business, request).split(/\s+/u), "upbeat", "ambient"];
    for (const q of [...new Set(words)]) {
      const list = await searchOpenverse(q, { pageSize: 10 }).catch(() => []);
      for (const t of list.slice(0, 4)) {
        try { return await importOpenverse(business, t.id, userId); } catch { /* next one */ }
      }
    }
  } catch (e) { console.warn("[openverse] auto track", (e as Error).message.slice(0, 160)); }
  return null;
}

/** The attribution lines of the tracks a post's montage uses (added to the caption). */
export async function creditsOf(trackIds: readonly string[]): Promise<string[]> {
  const ids = trackIds.filter((x) => /^[0-9a-f-]{36}$/iu.test(x));
  if (!ids.length) return [];
  const rows = await db().select({ credit: schema.musicTracks.credit }).from(schema.musicTracks).where(inArray(schema.musicTracks.id, ids));
  return rows.map((r) => r.credit).filter((c): c is string => Boolean(c));
}
