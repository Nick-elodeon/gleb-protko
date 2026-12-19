/**
 * «Видео» — ONE server task for a finished reel (owner 19.12: «не надо нагружать телеграм, всё в сервисе»; no browser, no editor):
 *   mode `captions` — a pool video → speech on our server (whisper.cpp / the brand's engines, `recogniseMainOnServer`) → ASS → ffmpeg burns
 *                      the captions in → 1080×1920 30 fps MP4 with the sound normalised → a NEW pool material of the same business;
 *   mode `montage`  — the existing build (from-materials.ts, not rewritten): the task starts it, follows its stage/percent and hands its
 *                      result (pool draft + project) back in the same shape.
 * Status: queued → working → done | failed, with `stage` and `percent` for a progress bar. Storage of state: in the server's memory, exactly
 * like from-materials (a restart loses only the status; the result already sits in the pool). The result lies in the pool, never in a post
 * (a post is made by the existing «Выложить» step from that material).
 * Load: ONE job works at a time on the 2-core server (the rest wait in `queued`, FIFO); a captions job has a hard ceiling (20 min + 4× the
 * video, ≤ 90 min) — the running whisper / ffmpeg are killed; a montage that finds the server busy with another build waits and retries.
 * Idempotency: the same request (same person, mode, videos, language) while it is queued / working / done ≤ 30 min returns the SAME job.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { HttpError, type Session } from "@/lib/auth";
import { assertCan, can } from "@/lib/auth/can";
import { storeSystemAsset } from "@/lib/assets";
import { objectToFile } from "@/lib/storage";
import { speechPcmFromFile } from "@/lib/video";
import type { Word } from "@/lib/montage/types";
import { VIDEO_LIMITS } from "./limits";
import { burnCaptions } from "./burn-captions";

type Lang = "lv" | "ru" | "en";
export type VideoJobMode = "captions" | "montage";
export type VideoJobStatus = "queued" | "working" | "done" | "failed";
export type VideoJobStage = "queued" | "prepare" | "speech" | "choose" | "render" | "save" | "plaques";

export type CaptionsInput = { mode: "captions"; business: Business; materialId: string;
  /** the language people speak in the video; absent = whisper detects it */
  speechLanguage?: Lang };
export type MontageInput = { mode: "montage"; business: Business; materialIds: string[]; language: Lang; request: string; aiConsent: boolean; speechConsent: boolean;
  speechLanguage?: Lang; speechLanguageAuto?: boolean; mainId?: string; keepWhole?: boolean; plaques?: boolean; captions?: boolean;
  roles?: Record<string, "speaking" | "broll"> };
export type VideoJobInput = CaptionsInput | MontageInput;

export type VideoJobResult = {
  assetId: string; url: string; seconds: number; words: number;
  /** captions: the new pool material */ materialId?: string; cards?: number;
  /** montage: the project in the editor and what the build said */ projectId?: string; summary?: string };

export type VideoJobView = { id: string; mode: VideoJobMode; status: VideoJobStatus; stage: VideoJobStage; percent: number; note?: string;
  /** place in the line while `queued` (1 = next) */ position?: number; elapsedSec: number; result?: VideoJobResult; error?: string };

type Job = Omit<VideoJobView, "elapsedSec" | "position"> & { userId: string; sig: string; startedAt: number; finishedAt?: number; run: () => Promise<void>; ac: AbortController };

// ------------------------------------------------------------------ pure

/** Percent of the whole job for a stage and the part of it done (0..1). Captions and montage have their own stage weights. Pure. */
export function jobPercent(mode: VideoJobMode, stage: VideoJobStage, part = 0): number {
  const p = Math.min(1, Math.max(0, part || 0));
  const bands: Record<VideoJobMode, Partial<Record<VideoJobStage, [number, number]>>> = {
    captions: { queued: [0, 0], prepare: [0, 5], speech: [5, 55], render: [55, 95], save: [95, 99] },
    montage: { queued: [0, 0], prepare: [0, 12], speech: [12, 40], choose: [40, 58], render: [58, 84], save: [84, 94], plaques: [94, 99] },
  };
  const [a, b] = bands[mode][stage] ?? [0, 0];
  return Math.round(a + (b - a) * p);
}

/** The same request = the same job. */
export function jobSig(userId: string, i: VideoJobInput): string {
  if (i.mode === "captions") return ["captions", userId, i.business, i.materialId, i.speechLanguage ?? "auto"].join("|");
  return ["montage", userId, i.business, i.mainId ?? "", [...new Set(i.materialIds)].join(","), i.language, i.keepWhole ? "whole" : "", i.captions === false ? "nocap" : "", i.request.trim()].join("|");
}

/** The hard ceiling of one captions job: 20 min + 4× the video (the speech and the burn), at most 90 min. Pure. */
export const captionsCeilingMs = (seconds: number) => Math.min(90 * 60_000, 20 * 60_000 + Math.max(0, seconds) * 4_000);

export const DONE_REUSE_MS = 30 * 60_000;
const KEEP_MS = 3 * 3600_000;

// ------------------------------------------------------------------ the queue (memory, one working job at a time)

const g = globalThis as unknown as { __gpVideoJobs?: { jobs: Map<string, Job>; line: string[]; active: string | null } };
const state = () => (g.__gpVideoJobs ??= { jobs: new Map<string, Job>(), line: [] as string[], active: null as string | null });

/** Test hook: forget every job (never used by the app). */
export function resetVideoJobs() { const s = state(); for (const j of s.jobs.values()) j.ac.abort(new Error("RESET")); s.jobs.clear(); s.line = []; s.active = null; }

function set(id: string, patch: Partial<Job>) { const j = state().jobs.get(id); if (j && j.status !== "done" && j.status !== "failed") Object.assign(j, patch); }
function finish(id: string, patch: Partial<Job>) { const j = state().jobs.get(id); if (j) Object.assign(j, patch, { finishedAt: Date.now() }); }

function pump() {
  const s = state();
  if (s.active) return;
  const id = s.line.shift();
  if (!id) return;
  const j = s.jobs.get(id);
  if (!j || j.status !== "queued") { pump(); return; }
  s.active = id;
  j.status = "working"; j.stage = "prepare"; j.percent = 0; j.startedAt = Date.now();
  void j.run().finally(() => { if (s.active === id) s.active = null; pump(); });
}

function view(j: Job): VideoJobView {
  const line = state().line;
  const pos = j.status === "queued" ? line.indexOf(j.id) + 1 : 0;
  return { id: j.id, mode: j.mode, status: j.status, stage: j.stage, percent: j.status === "done" ? 100 : j.percent, ...(j.note ? { note: j.note } : {}), ...(pos > 0 ? { position: pos } : {}),
    elapsedSec: Math.round(((j.finishedAt ?? Date.now()) - j.startedAt) / 1000), ...(j.result ? { result: j.result } : {}), ...(j.error ? { error: j.error } : {}) };
}

/** Status of a job of this person (null = unknown id, someone else's, or the server restarted). */
export function videoJobState(id: string, userId: string): VideoJobView | null {
  const j = state().jobs.get(id);
  return j && j.userId === userId ? view(j) : null;
}

/** The person's job that is still queued / working (a reload, another device): the working one first. */
export function openVideoJob(userId: string): string | null {
  let best: Job | null = null;
  const rank = (j: Job) => (j.status === "working" ? 1 : 0);
  for (const j of state().jobs.values()) if (j.userId === userId && (j.status === "queued" || j.status === "working") && (!best || rank(j) > rank(best) || (rank(j) === rank(best) && j.startedAt > best.startedAt))) best = j;
  return best?.id ?? null;
}

// ------------------------------------------------------------------ start

export type VideoJobDeps = {
  /** words of a 16 kHz mono sound; default: the server engines (stored words → whisper.cpp / the brand's cloud engine) */
  recognise?: (c: { pcm: Float32Array; assetId: string; materialId: string }, o: { business: Business; language: Lang | undefined; userId: string; signal: AbortSignal; onProgress: (p: number) => void }) => Promise<{ words: Word[]; failed?: string }>;
};

type PoolVideo = { m: typeof schema.materialItems.$inferSelect; a: typeof schema.assets.$inferSelect };

async function poolVideo(s: Session, materialId: string): Promise<PoolVideo> {
  const [r] = await db().select({ m: schema.materialItems, a: schema.assets }).from(schema.materialItems)
    .innerJoin(schema.assets, eq(schema.assets.id, schema.materialItems.assetId))
    .where(and(eq(schema.materialItems.id, materialId), isNull(schema.materialItems.deletedAt), isNull(schema.assets.deletedAt)));
  if (!r || r.m.kind !== "video" || r.a.kind !== "video" || !can(s, "pool.read", { type: "material", business: r.m.business })) throw new HttpError(404, "Видео не найдено в материалах.");
  return r;
}

/**
 * Create the job (or return the one already running for the same request). Validates before anything is queued: rights, the video, its
 * length, a lost file. Returns at once; the work runs in the background.
 */
export async function startVideoJob(s: Session, input: VideoJobInput, deps: VideoJobDeps = {}): Promise<{ jobId: string; reused: boolean }> {
  assertCan(s, "content.write", { business: input.business }, "Недостаточно прав для монтажа видео.");
  const st = state();
  const now = Date.now();
  for (const [id, j] of st.jobs) if (j.finishedAt && now - j.finishedAt > KEEP_MS) st.jobs.delete(id);
  const sig = jobSig(s.userId, input);
  for (const [id, j] of st.jobs) {
    if (j.sig !== sig) continue;
    if (j.status === "queued" || j.status === "working" || (j.status === "done" && now - (j.finishedAt ?? 0) < DONE_REUSE_MS)) return { jobId: id, reused: true };
  }
  let run: (j: Job) => Promise<void>;
  let seconds = 0;
  if (input.mode === "captions") {
    const v = await poolVideo(s, input.materialId);
    seconds = v.a.durationSec ?? 0;
    if (!(seconds > 0)) throw new HttpError(400, "Не удалось узнать длину видео.");
    if (seconds > VIDEO_LIMITS.maxWholeSeconds) throw new HttpError(400, `Видео ${Math.round(seconds)} с: для титров максимум ${VIDEO_LIMITS.maxWholeSeconds / 60} минут.`);
    const { checkOriginals } = await import("@/lib/pool/originals");
    if ((await checkOriginals([v.a])).get(v.a.id) === "lost") throw new HttpError(410, `Файл «${v.a.originalName ?? "video"}» потерян — пришлите видео заново.`);
    run = (j) => runCaptions(s, input, v, j, deps);
  } else {
    if (!input.materialIds.length) throw new HttpError(400, "Выберите видео.");
    if (input.mainId && !input.materialIds.includes(input.mainId)) throw new HttpError(400, "Основное видео должно быть среди выбранных.");
    if (input.request.trim().length < 3 && !input.keepWhole) throw new HttpError(400, "Напишите, что смонтировать (хотя бы несколько слов).");
    const fm = await import("./from-materials");
    await fm.preflightMainOriginal(s, { materialIds: input.materialIds, mainId: input.mainId, keepWhole: input.keepWhole });
    run = (j) => runMontage(s, input, j);
  }
  const id = randomUUID();
  const ac = new AbortController();
  const job: Job = { id, mode: input.mode, status: "queued", stage: "queued", percent: 0, userId: s.userId, sig, startedAt: now, ac, run: async () => undefined };
  job.run = async () => {
    // the hard ceiling of a captions job; a montage has its own (from-materials), here only a safety net
    const ceiling = setTimeout(() => ac.abort(new Error("CEILING")), input.mode === "captions" ? captionsCeilingMs(seconds) : 95 * 60_000);
    try { await run(job); }
    catch (e) {
      const msg = ac.signal.aborted
        ? (String((ac.signal.reason as Error | undefined)?.message) === "CEILING" ? "Не успели за отведённое время — попробуйте ещё раз или возьмите ролик короче." : "Остановлено.")
        : e instanceof HttpError ? e.message : `Не получилось: ${String((e as Error)?.message ?? e).replace(/\s+/gu, " ").slice(0, 200)}`;
      if (!(e instanceof HttpError)) console.error("[video-job]", id, (e as Error)?.message ?? e);
      finish(id, { status: "failed", error: msg });
    } finally { clearTimeout(ceiling); }
  };
  st.jobs.set(id, job);
  st.line.push(id);
  pump();
  return { jobId: id, reused: false };
}

// ------------------------------------------------------------------ captions

async function runCaptions(s: Session, input: CaptionsInput, v: PoolVideo, j: Job, deps: VideoJobDeps): Promise<void> {
  const id = j.id, signal = j.ac.signal;
  const stage = (st: VideoJobStage, part = 0, note?: string) => set(id, { stage: st, percent: jobPercent("captions", st, part), note });
  const dir = await mkdtemp(path.join(tmpdir(), "vidjob-"));
  // a person waits for this job: the background pool transcription stays off the 2 cores until it ends (as the montage build does)
  const { whileInteractive } = await import("./whisper-local");
  try {
    await whileInteractive(async () => {
      stage("prepare");
      const file = await objectToFile(v.a.storageKey, dir);
      const pcm = await speechPcmFromFile(file);
      if (!pcm) throw new HttpError(422, "В видео нет звука — титры делать не из чего.");
      if (signal.aborted) throw new Error("ABORTED");
      stage("speech");
      const recognise = deps.recognise ?? (async (c, o) => {
        const { recogniseMainOnServer } = await import("./main-speech");
        return recogniseMainOnServer({ pcm: c.pcm, assetId: c.assetId, materialId: c.materialId }, { business: o.business, language: o.language, userId: o.userId, signal: o.signal, onProgress: o.onProgress });
      });
      const heard = await recognise({ pcm, assetId: v.a.id, materialId: v.m.id }, { business: input.business, language: input.speechLanguage, userId: s.userId, signal,
        onProgress: (p) => stage("speech", p) });
      if (signal.aborted) throw new Error("ABORTED");
      if (!heard.words.length) throw new HttpError(422, heard.failed ? "Речь не удалось распознать (сервер занят или не справился) — попробуйте ещё раз." : "В видео не нашлось речи — титры делать не из чего.");
      stage("render");
      const out = path.join(dir, "captioned.mp4");
      const r = await burnCaptions({ src: file, out, words: heard.words, signal, onProgress: (p) => stage("render", p), maxBytes: VIDEO_LIMITS.maxBytes });
      stage("save");
      const buf = await readFile(out);
      if (buf.length > VIDEO_LIMITS.maxBytes) throw new HttpError(413, `Ролик вышел больше ${Math.round(VIDEO_LIMITS.maxBytes / 1024 ** 2)} МБ.`);
      const base = (v.a.originalName ?? v.m.title ?? "video").replace(/\.[^.]+$/u, "").replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 40) || "video";
      const asset = await storeSystemAsset({ buf, mime: "video/mp4", name: `${base}-titry.mp4`, source: "system", userId: s.userId, business: v.m.business ?? input.business });
      // the new material inherits what the source says about people / rights; it is ready, vertical, and says what it is
      const m = v.m;
      await db().update(schema.materialItems).set({
        state: "ready", orientation: "vertical", title: `Титры: ${m.title ?? base}`.slice(0, 120), description: "Готовый ролик 9:16 с вшитыми титрами.",
        ...(m.peopleState !== "unknown" ? { peopleState: m.peopleState, peopleSource: m.peopleSource } : {}),
        rights: m.rights, authorKind: m.authorKind, authorLabel: m.authorLabel,
      }).where(eq(schema.materialItems.id, asset.materialId));
      finish(id, { status: "done", stage: "save", percent: 100, note: undefined,
        result: { assetId: asset.id, materialId: asset.materialId, url: `/api/pool/${asset.materialId}/original`, seconds: +r.duration.toFixed(2), words: heard.words.length, cards: r.cards } });
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

// ------------------------------------------------------------------ montage (the existing build, not rewritten)

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const MONTAGE_POLL_MS = 2000;
export const MONTAGE_BUSY_WAIT_MS = 5000;

async function runMontage(s: Session, input: MontageInput, j: Job): Promise<void> {
  const id = j.id, signal = j.ac.signal;
  const fm = await import("./from-materials");
  const fmInput = { business: input.business, materialIds: input.materialIds, language: input.language, request: input.request, aiConsent: input.aiConsent, speechConsent: input.speechConsent,
    speechLanguage: input.speechLanguage, speechLanguageAuto: input.speechLanguageAuto, mainId: input.mainId, keepWhole: input.keepWhole, plaques: input.plaques, captions: input.captions, roles: input.roles };
  set(id, { stage: "prepare", percent: 0 });
  // another build (the editor's own button) holds the one build slot of the server: wait for it, as a queued job would
  let fmId: string | null = null;
  const waitUntil = Date.now() + 10 * 60_000;
  while (!fmId) {
    if (signal.aborted) throw new Error("ABORTED");
    try { fmId = fm.startFromMaterials(s, fmInput); }
    catch (e) {
      if (e instanceof HttpError && e.status === 409 && Date.now() < waitUntil) { set(id, { note: "ждём, пока закончится другая сборка" }); await sleep(MONTAGE_BUSY_WAIT_MS); continue; }
      throw e;
    }
  }
  for (;;) {
    if (signal.aborted) throw new Error("ABORTED");
    const st = fm.fromMaterialsState(fmId, s.userId);
    if (!st) throw new HttpError(500, "Сборка потерялась (сервер перезапускался?). Запустите ещё раз.");
    if (st.status === "error") throw new HttpError(500, st.message);
    if (st.status === "done") {
      const r = st.result;
      finish(id, { status: "done", stage: "save", percent: 100, note: undefined,
        result: { assetId: r.assetId, projectId: r.projectId, url: r.url, seconds: r.seconds, words: r.words, summary: r.summary } });
      return;
    }
    set(id, { stage: st.stage, percent: jobPercent("montage", st.stage, st.progress ?? 0), note: st.note });
    await sleep(MONTAGE_POLL_MS);
  }
}
