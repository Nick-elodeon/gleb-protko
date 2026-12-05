/**
 * Music library of a business (server side of the editor's «Музыка»). A track is a private `att/…` asset (class C2, never public);
 * it is served only by `/api/video/music/[id]/file` after a session and a business check, so any device can fetch it for the
 * preview and for the export (the export itself runs in the browser). Reading: staff of the business (same as the video
 * projects); writing: `content.write` on the business. The licence of a track is the uploader's responsibility (the UI says so).
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { HttpError, type Session } from "@/lib/auth";
import { assertCan, can } from "@/lib/auth/can";
import { attachmentKey } from "@/lib/files/keys";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { putObject } from "@/lib/storage";
import type { Business, MusicTrack } from "@/lib/db/schema";

export const MUSIC_LIMITS = { maxBytes: 30 * 1024 * 1024, maxPerBusiness: 50, maxTags: 8, maxTagLen: 24 } as const;
export const MUSIC_FORMATS = "MP3, M4A, WAV, AAC, OGG";
const NOT_FOUND = () => new HttpError(404, "Трек не найден");

type Kind = { ext: string; mime: string };
/** What the bytes say, not what the name claims. */
export function sniffAudio(buf: Uint8Array): Kind | null {
  const at = (i: number, s: string) => s.split("").every((c, k) => buf[i + k] === c.charCodeAt(0));
  if (buf.length < 12) return null;
  if (at(0, "ID3")) return { ext: "mp3", mime: "audio/mpeg" };
  if (at(0, "RIFF") && at(8, "WAVE")) return { ext: "wav", mime: "audio/wav" };
  if (at(0, "OggS")) return { ext: "ogg", mime: "audio/ogg" };
  if (at(4, "ftyp")) return { ext: "m4a", mime: "audio/mp4" };
  if (buf[0] === 0xff && (buf[1] & 0xf0) === 0xf0) {
    // ADTS (AAC) has layer bits 00; MPEG audio frames have a non-zero layer
    return (buf[1] & 0x06) === 0 ? { ext: "aac", mime: "audio/aac" } : { ext: "mp3", mime: "audio/mpeg" };
  }
  return null;
}

export function cleanTags(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,;\n]/u) : [];
  const out: string[] = [];
  for (const t of list) {
    const v = String(t).trim().replace(/\s+/gu, " ").slice(0, MUSIC_LIMITS.maxTagLen);
    if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
    if (out.length >= MUSIC_LIMITS.maxTags) break;
  }
  return out;
}
export const cleanName = (n: string) => n.replace(/\.[a-z0-9]{2,4}$/iu, "").replace(/[\u0000-\u001f]/gu, "").replace(/\s+/gu, " ").trim().slice(0, 120);

const T = () => schema.musicTracks;

export type MusicTrackView = { id: string; business: Business; name: string; tags: string[]; durationSec: number | null; bytes: number; mime: string; isDefault: boolean; createdAt: string; url: string };
const view = (r: MusicTrack): MusicTrackView => ({
  id: r.id, business: r.business, name: r.name, tags: r.tags, durationSec: r.durationSec, bytes: r.bytes, mime: r.mime, isDefault: r.isDefault,
  createdAt: r.createdAt.toISOString(), url: `/api/video/music/${r.id}/file`,
});

/** Staff of the business that sees the video section. */
export function canReadMusic(s: Session, business: Business): boolean { return s.businesses.includes(business) && can(s, "nav.marketing"); }
function assertRead(s: Session, business: Business) { if (!canReadMusic(s, business)) throw NOT_FOUND(); }
function assertWrite(s: Session, business: Business) { assertCan(s, "content.write", { business }, "Недостаточно прав для музыкальной библиотеки."); }

export async function listTracks(s: Session, business: Business): Promise<MusicTrackView[]> {
  assertRead(s, business);
  const rows = await db().select().from(T()).where(and(eq(T().business, business), isNull(T().deletedAt))).orderBy(sql`${T().isDefault} desc`, asc(T().name));
  return rows.map(view);
}

async function load(id: string): Promise<MusicTrack> {
  if (!/^[0-9a-f-]{36}$/iu.test(id)) throw NOT_FOUND();
  const [r] = await db().select().from(T()).where(and(eq(T().id, id), isNull(T().deletedAt)));
  if (!r) throw NOT_FOUND();
  return r;
}

export type UploadInput = { business: Business; fileName: string; data: Buffer; name?: string; tags?: unknown; durationSec?: number | null; makeDefault?: boolean };

export async function uploadTrack(s: Session, i: UploadInput): Promise<MusicTrackView> {
  assertWrite(s, i.business);
  if (!i.data.length) throw new HttpError(400, "Выберите аудиофайл.");
  if (i.data.length > MUSIC_LIMITS.maxBytes) throw new HttpError(413, "Трек больше 30 МБ.");
  const kind = sniffAudio(i.data);
  if (!kind) throw new HttpError(422, `Не похоже на аудиофайл. Подойдут ${MUSIC_FORMATS}.`);
  const name = cleanName(i.name?.trim() || i.fileName) || "Трек";
  const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(T()).where(and(eq(T().business, i.business), isNull(T().deletedAt)));
  if (n >= MUSIC_LIMITS.maxPerBusiness) throw new HttpError(422, `В библиотеке уже ${n} треков (максимум ${MUSIC_LIMITS.maxPerBusiness}). Удалите ненужные.`);
  const key = attachmentKey(kind.ext);
  await putObject(key, i.data, kind.mime);
  const dur = i.durationSec && Number.isFinite(i.durationSec) && i.durationSec > 0 && i.durationSec < 36_000 ? +i.durationSec.toFixed(2) : null;
  const row = await withTx(async (tx) => {
    const [asset] = await tx.insert(schema.assets).values({
      kind: "audio", storageKey: key, mime: kind.mime, bytes: i.data.length, durationSec: dur, source: "web",
      originalName: i.fileName.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(0, 120), dataClass: "C2", visibility: "private", createdBy: s.userId,
    }).returning({ id: schema.assets.id });
    const first = n === 0;
    const makeDefault = i.makeDefault ?? first;
    if (makeDefault) await tx.update(T()).set({ isDefault: false, updatedAt: new Date() }).where(and(eq(T().business, i.business), eq(T().isDefault, true), isNull(T().deletedAt)));
    const [r] = await tx.insert(T()).values({
      business: i.business, assetId: asset!.id, name, tags: cleanTags(i.tags), durationSec: dur, bytes: i.data.length, mime: kind.mime,
      isDefault: makeDefault, uploadedBy: s.userId,
    }).returning();
    await mutate(tx, { entityType: "music_track", entityId: r!.id, actor: userActor(s.userId), action: "create", changes: { трек: [null, name], бизнес: [null, i.business] } });
    return r!;
  });
  return view(row);
}

export type UpdateInput = { name?: string; tags?: unknown; isDefault?: boolean };

export async function updateTrack(s: Session, id: string, p: UpdateInput): Promise<MusicTrackView> {
  const cur = await load(id);
  assertRead(s, cur.business);
  assertWrite(s, cur.business);
  const set: Partial<typeof cur> = { updatedAt: new Date() };
  const changes: Record<string, [unknown, unknown]> = {};
  if (p.name !== undefined) {
    const n = cleanName(p.name);
    if (!n) throw new HttpError(400, "Название не может быть пустым.");
    set.name = n; changes.название = [cur.name, n];
  }
  if (p.tags !== undefined) { set.tags = cleanTags(p.tags); changes.теги = [cur.tags.join(", "), set.tags.join(", ")]; }
  const row = await withTx(async (tx) => {
    if (p.isDefault === true && !cur.isDefault) {
      await tx.update(T()).set({ isDefault: false, updatedAt: new Date() }).where(and(eq(T().business, cur.business), eq(T().isDefault, true), isNull(T().deletedAt)));
      set.isDefault = true; changes.основной = [false, true];
    } else if (p.isDefault === false && cur.isDefault) { set.isDefault = false; changes.основной = [true, false]; }
    const [r] = await tx.update(T()).set(set).where(eq(T().id, id)).returning();
    if (Object.keys(changes).length) await mutate(tx, { entityType: "music_track", entityId: id, actor: userActor(s.userId), action: "update", changes });
    return r!;
  });
  return view(row);
}

/** Soft delete: the row and its asset stay (`deleted_at`); a deleted default leaves the business without a default. */
export async function deleteTrack(s: Session, id: string): Promise<void> {
  const cur = await load(id);
  assertRead(s, cur.business);
  assertWrite(s, cur.business);
  await withTx(async (tx) => {
    const now = new Date();
    await tx.update(T()).set({ deletedAt: now, isDefault: false, updatedAt: now }).where(eq(T().id, id));
    await tx.update(schema.assets).set({ deletedAt: now }).where(eq(schema.assets.id, cur.assetId));
    await mutate(tx, { entityType: "music_track", entityId: id, actor: userActor(s.userId), action: "delete", changes: { трек: [cur.name, null] } });
  });
}

/** Where the bytes of a track live, for the serving route: 404 for another business, a deleted track or an unknown id. */
export async function trackFile(s: Session, id: string): Promise<{ key: string; mime: string; name: string; bytes: number }> {
  const t = await load(id);
  assertRead(s, t.business);
  const [a] = await db().select().from(schema.assets).where(and(eq(schema.assets.id, t.assetId), isNull(schema.assets.deletedAt)));
  if (!a || a.visibility !== "private") throw NOT_FOUND();
  return { key: a.storageKey, mime: t.mime, name: t.name, bytes: t.bytes };
}

/** The default track of a business (a new project starts with it); null when none. Server code only: the caller has checked the business. */
export async function defaultTrackOf(business: Business): Promise<{ id: string; name: string } | null> {
  const [r] = await db().select({ id: T().id, name: T().name }).from(T()).where(and(eq(T().business, business), eq(T().isDefault, true), isNull(T().deletedAt))).limit(1);
  return r ?? null;
}

/** A track id from a montage document must belong to the project's business (a document never reaches into another business's library). */
export async function trackBelongs(id: string, business: Business): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/iu.test(id)) return false;
  const [r] = await db().select({ id: T().id }).from(T()).where(and(eq(T().id, id), eq(T().business, business), isNull(T().deletedAt)));
  return Boolean(r);
}
