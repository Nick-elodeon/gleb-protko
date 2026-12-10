/**
 * A b-roll piece as its own short clip in the pool (server, ffmpeg): the piece plus BROLL.handle seconds of spare picture on each side,
 * 1080×1920 30 fps H.264 without sound, a hidden working file of the business (source «system», `internal`: never listed in «Материалы»). The editor plays and exports
 * it like any insert — a few MB instead of the 0.4–1.5 GB original, so moving, trimming and exporting stay fast in the browser.
 * Used by «Ролик из материалов» for the director's b-roll and by the editor when the person adds own b-roll from «Материалы».
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { MaterialItem } from "@/lib/db/schema/pool";
import { storeSystemAsset } from "@/lib/assets";
import { HttpError } from "@/lib/auth";
import { objectToFile } from "@/lib/storage";
import { probe } from "@/lib/video";
import { clipWindow } from "./broll";
import { cachedProxy, proxySize } from "./proxy";

const VF = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,format=yuv420p";
const VF_BIG = "scale=1080:1920:force_original_aspect_ratio=increase:flags=bilinear,crop=1080:1920,fps=30,setsar=1,format=yuv420p";

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", ...args]);
    let err = "";
    const killer = setTimeout(() => p.kill("SIGKILL"), 5 * 60_000);
    p.stderr.on("data", (d) => (err = (err + d).slice(-600)));
    p.on("error", (e) => { clearTimeout(killer); reject(e); });
    p.on("close", (code) => { clearTimeout(killer); if (code === 0) resolve(); else reject(new Error(`ffmpeg ${code}: ${err}`)); });
  });
}

export type BrollClip = { assetId: string; from: number; srcDur: number };

/** Renders [piece − handle, piece + handle] of `file` and stores it as a hidden working file of `business` (marks inherited from the source). `from`: where the piece starts in the clip. */
export async function storeBrollClip(o: { file: string; sourceDur: number; start: number; end: number; business: Business; userId: string | null; name: string; source?: Pick<MaterialItem, "peopleState" | "peopleSource" | "rights" | "authorKind" | "authorLabel"> | null; dir: string;
  /** spare picture each side (default BROLL.handle) */
  handle?: number;
  /** a 4K original read directly (no proxy): the cheaper scaler */
  big?: boolean }): Promise<BrollClip> {
  const w = clipWindow({ start: o.start, end: o.end }, o.sourceDur, o.handle);
  const out = path.join(o.dir, `broll-${Date.now().toString(36)}-${Math.round(o.start * 1000)}.mp4`);
  // input seeking (-ss before -i): only this window (from the key frame before it) is decoded, never the whole clip
  await ffmpeg(["-y", "-threads", "2", "-ss", w.start.toFixed(3), "-t", (w.end - w.start).toFixed(3), "-i", o.file, "-an", "-vf", o.big ? VF_BIG : VF, "-threads", "2",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-g", "30", "-movflags", "+faststart", out]);
  const buf = await readFile(out);
  await rm(out, { force: true });
  const srcDur = +(await probeBuffer(buf, o.dir)).toFixed(3);
  const name = o.name.replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 40) || "broll";
  const a = await storeSystemAsset({ buf, mime: "video/mp4", name: `${name}.mp4`, source: "system", userId: o.userId, business: o.business });
  await db().update(schema.materialItems).set({
    state: "ready", orientation: "vertical", title: `Подсъём: ${o.name}`.slice(0, 120), updatedAt: new Date(),
    ...(o.source ? { peopleState: o.source.peopleState, peopleSource: o.source.peopleSource, rights: o.source.rights, authorKind: o.source.authorKind, authorLabel: o.source.authorLabel } : {}),
  }).where(eq(schema.materialItems.id, a.materialId));
  return { assetId: a.id, from: w.from, srcDur: Math.max(srcDur, +(w.end - w.start).toFixed(3) - 0.05) };
}

async function probeBuffer(buf: Buffer, dir: string): Promise<number> {
  const { writeFile } = await import("node:fs/promises");
  const f = path.join(dir, `probe-${Date.now().toString(36)}.mp4`);
  await writeFile(f, buf);
  try { return (await probe(f)).duration; } finally { await rm(f, { force: true }); }
}

/**
 * Own b-roll from «Материалы» in the editor: a video material of this business (or «Общее») → a clip from `start`, `len` seconds long
 * (plus handles), as above. The 1.5 GB original never goes to the browser for the export.
 */
export async function brollFromMaterial(o: { assetId: string; start: number; len: number; business: Business; userId: string | null }): Promise<BrollClip & { name: string; len: number }> {
  const M = schema.materialItems, A = schema.assets;
  const [row] = await db().select({ m: M, a: A }).from(M).innerJoin(A, eq(A.id, M.assetId))
    .where(and(eq(M.assetId, o.assetId), isNull(M.deletedAt), isNull(A.deletedAt))).limit(1);
  if (!row || row.m.kind !== "video") throw new HttpError(404, "Видео не найдено в материалах.");
  if (row.m.business && row.m.business !== o.business) throw new HttpError(403, "Это видео другого бизнеса.");
  const dir = await mkdtemp(path.join(tmpdir(), "broll-"));
  try {
    // the montage build's proxy of this video (proxy.ts) when it is ready: the 4K original is not decoded again for a short insert
    const px = await cachedProxy(row.a.id, row.a.bytes);
    const file = px?.file ?? await objectToFile(row.a.storageKey, dir);
    const sp = px ? null : await probe(file);
    const dur = px?.probe.duration ?? sp!.duration;
    const start = Math.max(0, Math.min(o.start, dur - 0.5));
    const len = Math.max(0.5, Math.min(o.len, dur - start));
    const name = row.m.title || row.a.originalName?.replace(/\.[^.]+$/u, "") || "видео";
    // no proxy yet: only this window of the original is decoded; its proxy is queued for the next time
    const big = !!sp && !!proxySize(sp.width, sp.height);
    if (big) void import("./proxy-prewarm").then((m) => m.queueProxyPrewarm({ id: row.a.id, kind: "video" })).catch(() => undefined);
    const clip = await storeBrollClip({ file, sourceDur: dur, start, end: start + len, business: o.business, userId: o.userId, name, source: row.m, dir, ...(big ? { big: true } : {}) });
    return { ...clip, name, len: +len.toFixed(3) };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
