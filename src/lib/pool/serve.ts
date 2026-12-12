/**
 * Serving raw pool materials (M0-1, MARKETING-PLAN A.0-2): `/api/pool/[id]/(thumb|preview|original)`.
 *
 * - no session → 401; unknown id, deleted, not a `pool/…` key, another business → 404 (existence is not revealed);
 * - `pool.read` on the material's business (null business = «Общее»: everyone with the right);
 * - the original (and the video, which has no separate preview until the 720p proxy of M1) of a material with people or
 *   unchecked people is C2: a viewer gets 403, everyone else is audited (`read_original`, who and when);
 * - S3: the original is a redirect to a 5-minute presigned URL; previews are streamed. Always `private, no-store`.
 *
 * `[id]` is the material id or the asset id of its file (UI that only knows the asset of a post source uses the latter).
 */
import { and, eq, isNull, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { env } from "@/lib/env";
import { getObject, objectExists, objectResponse, objectToFile, putObject, signedGetUrl } from "@/lib/storage";
import { t } from "@/i18n";
import { isPoolKey, poolThumbKey } from "@/lib/files/keys";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { makePoolPreview, makePoolThumb } from "./media";

export const POOL_VARIANTS = ["thumb", "preview", "original", "audio"] as const;
export type PoolVariant = (typeof POOL_VARIANTS)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const TYPES: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", mp4: "video/mp4", mov: "video/quicktime", m4v: "video/mp4", webm: "video/webm", ogg: "audio/ogg", oga: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };

const jsonError = (status: number, error: string) =>
  new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const notFound = () => jsonError(404, "Файл не найден");

function headers(contentType: string, length: number, name: string): Record<string, string> {
  return {
    "content-type": contentType, "content-length": String(length), "cache-control": "private, no-store",
    "x-content-type-options": "nosniff", "content-disposition": `inline; filename="${name}"`, "content-security-policy": "default-src 'none'; sandbox",
  };
}

export async function servePoolFile(session: Session | null, id: string, variant: string, req?: Request): Promise<Response> {
  if (!session) return jsonError(401, "Нужно войти");
  if (!UUID.test(id) || !(POOL_VARIANTS as readonly string[]).includes(variant)) return notFound();
  const M = schema.materialItems, A = schema.assets;
  const rows = await db().select({ m: M, a: A }).from(M).innerJoin(A, eq(A.id, M.assetId))
    .where(and(or(eq(M.id, id), eq(M.assetId, id)), isNull(M.deletedAt), isNull(A.deletedAt))).limit(2);
  const hit = rows.find((r) => r.m.id === id) ?? rows[0];
  if (!hit || !isPoolKey(hit.a.storageKey)) return notFound();
  const { m, a } = hit;
  if (!can(session, "pool.read", { type: "material", business: m.business })) return notFound();

  const withPeople = m.peopleState !== "none";
  // 13: a viewer sees only thumbnails of materials confirmed «без людей»; anything with people (or unchecked) is closed to them in every variant.
  const viewerOnly = !can(session, "pool.read", { type: "material", business: m.business, dataClass: "C2" });
  if (withPeople && viewerOnly) {
    return jsonError(403, "Материалы с людьми доступны только сотрудникам с правом работы с материалами.");
  }
  // 13 P2-11 (M1 review): a viewer gets ONLY the thumbnail, and nothing of a possible minor or of a material with special data in its note.
  if (viewerOnly && (variant !== "thumb" || m.minorsPossible || m.sensitive)) {
    return jsonError(403, "Наблюдателю доступны только миниатюры материалов без людей.");
  }
  const isOriginalBytes = variant === "original" || variant === "audio" || (variant === "preview" && a.kind !== "image");
  if (isOriginalBytes && withPeople && !can(session, "pool.read", { type: "material", business: m.business, dataClass: "C2" })) {
    return jsonError(403, "Оригинал материала с людьми доступен только сотрудникам с правом работы с материалами.");
  }

  // the stored file is gone (owner 12.12): said in words, marked for the lists, and fetched again from Telegram in the background when it can be
  if (isOriginalBytes && (await objectExists(a.storageKey)) === false) {
    void import("./originals").then((o) => o.checkOriginals([a])).catch(() => undefined);
    return jsonError(410, t("montage.lost.file", { name: a.originalName ?? "video" }));
  }
  try {
    if (variant === "thumb") {
      let key = a.thumbKey && isPoolKey(a.thumbKey) ? a.thumbKey : null;
      if (!key && a.kind === "image") {
        // Materials stored before their preview existed: make it once (local, private like the original).
        const t = await makePoolThumb(await getObject(a.storageKey));
        if (!t) return notFound();
        key = poolThumbKey(a.storageKey);
        await putObject(key, t, "image/jpeg");
        await db().update(A).set({ thumbKey: key }).where(eq(A.id, a.id));
      }
      if (!key && a.kind === "video") {
        // A video whose poster the intake never made (montage results, remix versions, old uploads): one frame, once.
        key = await makeVideoPoster(a.storageKey, a.durationSec ?? null).catch(() => null);
        if (key) await db().update(A).set({ thumbKey: key }).where(eq(A.id, a.id));
      }
      if (!key) return notFound();
      const buf = await getObject(key);
      return new Response(new Uint8Array(buf), { headers: headers("image/jpeg", buf.length, "thumb.jpg") });
    }
    if (variant === "preview" && a.kind === "image") {
      const buf = await makePoolPreview(await getObject(a.storageKey));
      return new Response(new Uint8Array(buf), { headers: headers("image/jpeg", buf.length, "preview.jpg") });
    }
    // The sound of a video only (speech recognition in the browser): mono 16 kHz WAV, ~2 MB a minute instead of a 1.5 GB .MOV
    // that the browser had to download and decode whole before recognising a word.
    if (variant === "audio") {
      if (a.kind !== "video" && a.kind !== "audio") return notFound();
      if (withPeople) await withTx((tx) => mutate(tx, { entityType: "material", entityId: m.id, action: "read_original", actor: userActor(session.userId), changes: { variant: [null, "audio"], people_state: [null, m.peopleState] } }));
      const wav = await speechAudio(a.storageKey);
      if (!wav) return notFound();
      return new Response(new Uint8Array(wav), { headers: headers("audio/wav", wav.length, "speech.wav") });
    }
    // Original bytes (and the video / voice preview). A player asks for many byte ranges: audit the first one only.
    const firstRange = !req?.headers.get("range") || /^bytes=0-/u.test(req.headers.get("range") ?? "");
    if (withPeople && firstRange) {
      await withTx((tx) => mutate(tx, {
        entityType: "material", entityId: m.id, action: "read_original", actor: userActor(session.userId),
        changes: { variant: [null, variant], people_state: [null, m.peopleState] },
      }));
    }
    const ext = a.storageKey.split(".").pop() ?? "";
    const type = TYPES[ext] ?? a.mime ?? "application/octet-stream";
    if (env().STORAGE_DRIVER === "s3") {
      const url = await signedGetUrl(a.storageKey, { seconds: 300, disposition: `inline; filename="original.${ext}"`, contentType: type });
      return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, no-store" } });
    }
    // .mov from an iPhone is H.264/HEVC in a QuickTime box: as video/mp4 Chrome plays it too (as video/quicktime it refuses)
    const playable = type === "video/quicktime" ? "video/mp4" : type;
    const { "content-length": _len, ...h } = headers(playable, 0, `original.${ext}`);
    void _len;
    return await objectResponse(req ?? new Request("http://local/"), a.storageKey, h);
  } catch {
    return notFound();
  }
}

async function makeVideoPoster(storageKey: string, durationSec: number | null): Promise<string | null> {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { extractFrame } = await import("@/lib/video");
  const dir = await mkdtemp(path.join(tmpdir(), "poster-"));
  try {
    const file = await objectToFile(storageKey, dir);
    const at = durationSec ? Math.min(1, durationSec / 2) : 0.5;
    const t = await makePoolThumb(await extractFrame(file, at));
    if (!t) return null;
    const key = poolThumbKey(storageKey);
    await putObject(key, t, "image/jpeg");
    return key;
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/** Mono 16 kHz 16-bit WAV of a stored video's sound (ffmpeg reads only the audio stream), or null when it has none. */
async function speechAudio(storageKey: string): Promise<Buffer | null> {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { spawn } = await import("node:child_process");
  const { FFMPEG_KEEP_AUDIO_START } = await import("@/lib/video-editor/audio");
  const dir = await mkdtemp(path.join(tmpdir(), "speech-"));
  try {
    const file = await objectToFile(storageKey, dir);
    return await new Promise<Buffer | null>((resolve) => {
      // the container's t = 0 kept (a late-starting audio track gives captions that early otherwise)
      const p = spawn("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-vn", ...FFMPEG_KEEP_AUDIO_START, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"]);
      const out: Buffer[] = [];
      const killer = setTimeout(() => p.kill("SIGKILL"), 5 * 60_000);
      p.stdout.on("data", (b: Buffer) => out.push(b));
      p.on("error", () => resolve(null));
      p.on("close", (code) => { clearTimeout(killer); const buf = Buffer.concat(out); resolve(code === 0 && buf.length > 44 ? buf : null); });
    });
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
