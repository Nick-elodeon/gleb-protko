/**
 * Speech → timed words on our own server (whisper.cpp, the model is baked into the image). The montage never needs
 * Gemini or any paid API for speech; the sound does not leave the server. `available()` is false in dev without the binary.
 */
import { cpus } from "node:os";
import { spawn } from "node:child_process";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { fillSpans, guardWords, type GuardSpan } from "@/lib/montage/asr-guard";
import { decodeLong, LONG, nextPace, type LongWord, type ModelTier, type Pace } from "./whisper-plan";

export const WHISPER_BIN = process.env.WHISPER_BIN ?? "/usr/local/bin/whisper-cli";
export const WHISPER_MODEL = process.env.WHISPER_MODEL ?? "/opt/whisper/ggml-large-v3-turbo-q5_0.bin";
/** The fast model of long clips (whisper-plan.ts): ≈ 5× faster than turbo on 2 cores; its wording is corrected by the AI text fix. */
export const WHISPER_FAST_MODEL = process.env.WHISPER_FAST_MODEL ?? "/opt/whisper/ggml-small-q5_1.bin";

export type LocalWord = { text: string; start: number; end: number };

export async function whisperAvailable(): Promise<boolean> {
  try { await access(WHISPER_BIN, constants.X_OK); await access(WHISPER_MODEL, constants.R_OK); return true; } catch { return false; }
}

type WhisperToken = { text: string; offsets?: { from: number; to: number }; t_dtw?: number };
type WhisperJson = { result?: { language?: string }; transcription?: Array<{ offsets: { from: number; to: number }; text: string; tokens?: WhisperToken[] }> };

/**
 * Full JSON with DTW token times (`-ojf -dtw`): a word starts at the DTW time of its first token — accurate to ~50 ms,
 * unlike segment offsets that drift by seconds on noisy speech. Falls back to segment offsets without tokens.
 */
export function wordsFromWhisperTokens(j: WhisperJson): { words: LocalWord[]; language: string | null } | null {
  const toks: Array<{ text: string; t: number; end: number }> = [];
  for (const seg of j.transcription ?? []) {
    for (const tk of seg.tokens ?? []) {
      if (!tk.text || /^\[_|^<\|/.test(tk.text)) continue;
      const t = typeof tk.t_dtw === "number" && tk.t_dtw >= 0 ? tk.t_dtw / 100 : (tk.offsets?.from ?? seg.offsets.from) / 1000;
      toks.push({ text: tk.text, t, end: (tk.offsets?.to ?? seg.offsets.to) / 1000 });
    }
  }
  if (!toks.length) return null;
  // whisper's tokens are byte pieces: a Latvian letter split between two tokens comes out as «�». The segment text is whole,
  // so the words take their letters from it and only their times from the tokens.
  const segWords = (j.transcription ?? []).map((sg) => sg.text.replace(/\[[^\]]*\]/g, "")).join(" ").split(/\s+/u).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const words: LocalWord[] = [];
  for (const tk of toks) {
    const clean = tk.text.replace(/\[[^\]]*\]/g, "");
    if (!clean.trim()) continue;
    const prev = words[words.length - 1];
    if (prev && (!/^\s/.test(clean) || !/[\p{L}\p{N}]/u.test(clean))) { prev.text += clean.trim(); continue; }
    words.push({ text: clean.trim(), start: +tk.t.toFixed(3), end: +tk.t.toFixed(3) });
  }
  const tokenWords = words.filter((w) => w.text);
  if (segWords.length === tokenWords.length) tokenWords.forEach((w, i) => { w.text = segWords[i]; });
  else for (const w of tokenWords) w.text = w.text.replace(/\uFFFD+/gu, "");
  // a word ends where the next one starts (at most 1 s later), the last one where its segment ends
  const lastEnd = toks[toks.length - 1].end;
  for (let i = 0; i < words.length; i++) {
    const next = words[i + 1]?.start ?? Math.max(lastEnd, words[i].start + 0.3);
    words[i].end = +Math.max(words[i].start + 0.08, Math.min(next, words[i].start + 1.0)).toFixed(3);
  }
  return { words: words.filter((w) => w.text), language: j.result?.language ?? null };
}

/** whisper.cpp JSON (one segment per word: `-ml 1 -sow`) → words; pieces without letters/digits are glued to the previous word. */
export function wordsFromWhisperJson(j: WhisperJson): { words: LocalWord[]; language: string | null } {
  const words: LocalWord[] = [];
  for (const seg of j.transcription ?? []) {
    const raw = seg.text.replace(/\[[^\]]*\]|\([^)]*\)/g, "");
    const text = raw.trim();
    if (!text) continue;
    const start = seg.offsets.from / 1000, end = Math.max(seg.offsets.to / 1000, start + 0.05);
    const prev = words[words.length - 1];
    if (prev && (!/[\p{L}\p{N}]/u.test(text) || !/^\s/.test(raw))) { prev.text += text; prev.end = Math.max(prev.end, end); continue; }
    words.push({ text, start: +start.toFixed(3), end: +end.toFixed(3) });
  }
  return { words, language: j.result?.language ?? null };
}

export { WHISPER_TIMEOUT, whisperTimeoutMs } from "./whisper-timeout";

export type WhisperPriority = "montage" | "background";

/** In this process: at most one whisper run at a time; montage requests are served before the background ones. */
const slot: { busy: boolean; waiting: Array<{ prio: WhisperPriority; go: () => void }> } = { busy: false, waiting: [] };
const ADVISORY_KEY = 7_340_017; // one whisper.cpp for the whole server: the worker (background) and the web process (montage) share this key
/**
 * «A person is waiting» (10.12): every interactive request (captions, a montage build) holds this key SHARED from the moment it asks for the
 * slot until it is done, in any process. The background queue looks at it (pg_locks) before it starts a file and while it runs one.
 */
export const PRIORITY_KEY = 7_340_018;
/** The background waits at most this long in a row for interactive jobs before it starts a file anyway (never starved forever). */
export const BACKGROUND_MAX_YIELD_MS = 10 * 60_000;

/** The run was stopped because a person is waiting for the slot (background) or the caller gave up (deadline). */
export class WhisperAborted extends Error { constructor(why: string) { super(why); this.name = "WhisperAborted"; } }

function releaseLocal() {
  const next = slot.waiting.findIndex((w) => w.prio === "montage");
  const [w] = slot.waiting.splice(next >= 0 ? next : 0, 1);
  if (w) w.go(); else slot.busy = false;
}

/** An interactive request waits for the slot in THIS process (it does not hold the priority key yet). */
export const localInteractiveWaiting = () => slot.waiting.some((w) => w.prio === "montage");

type Tx = { execute: (q: import("drizzle-orm").SQL) => PromiseLike<unknown> };
/** Interactive requests of other connections (any process) holding the priority key. */
export async function interactiveWaiting(tx: Tx): Promise<boolean> {
  const { sql } = await import("drizzle-orm");
  const r = await tx.execute(sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and classid = 0 and objid = ${PRIORITY_KEY} and objsubid = 1 and granted and pid <> pg_backend_pid()`) as unknown as Array<{ n: number }>;
  return (r[0]?.n ?? 0) > 0;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((ok) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); ok(); }, { once: true });
});

export type SlotOpts = {
  pollMs?: number; useDb?: boolean;
  /** the caller gives up (a deadline): waiting stops / the run is told to stop; rejects with WhisperAborted */
  signal?: AbortSignal;
  /** how long the request waited for the slot (logged by the caller: «slot wait N s») */
  onWait?: (ms: number) => void;
  /** background only: stop the run (signal to `fn`) when a person starts waiting; default true */
  preemptible?: boolean;
  /** background only: how long it yields to interactive jobs before starting anyway */
  maxYieldMs?: number;
};

/**
 * Never two whisper.cpp processes at once (7 GB server), and a person never waits behind the background queue (10.12: 8 s of hole audio
 * sat 4+ minutes behind a pool file):
 *  - in this process, a priority queue (montage first);
 *  - across the web and worker processes, a Postgres advisory lock held in a transaction while `fn` runs. An interactive request first takes
 *    the PRIORITY key shared (it is «waiting»), then polls for the slot. The background does not START while one waits (at most
 *    `maxYieldMs` in a row) and, while it runs, its `fn` gets an aborted signal as soon as one waits — the caller kills whisper.cpp and
 *    tries the file again later.
 * `fn` receives the signal (aborted on preemption or the caller's own `signal`).
 */
export async function withWhisperSlot<T>(prio: WhisperPriority, fn: (signal: AbortSignal) => Promise<T>, opts: SlotOpts = {}): Promise<T> {
  const t0 = Date.now();
  const ac = new AbortController();
  const outer = opts.signal;
  const onOuter = () => ac.abort(new WhisperAborted("ABORTED"));
  if (outer?.aborted) throw new WhisperAborted("ABORTED");
  outer?.addEventListener("abort", onOuter, { once: true });
  try {
    if (slot.busy) {
      await new Promise<void>((go, fail) => {
        const w = { prio, go: () => { outer?.removeEventListener("abort", drop); go(); } };
        const drop = () => { const i = slot.waiting.indexOf(w); if (i >= 0) slot.waiting.splice(i, 1); fail(new WhisperAborted("ABORTED")); };
        outer?.addEventListener("abort", drop, { once: true });
        slot.waiting.push(w);
      });
    } else slot.busy = true;
    try {
      const watchPreempt = prio === "background" && opts.preemptible !== false;
      if (opts.useDb === false || process.env.WHISPER_NO_DB_LOCK === "1") {
        opts.onWait?.(Date.now() - t0);
        if (!watchPreempt) return await fn(ac.signal);
        const timer = setInterval(() => { if (localInteractiveWaiting()) ac.abort(new WhisperAborted("PREEMPTED")); }, opts.pollMs ?? 1000);
        try { return await fn(ac.signal); } finally { clearInterval(timer); }
      }
      const { db } = await import("@/lib/db");
      const { sql } = await import("drizzle-orm");
      return await db().transaction(async (tx) => {
        const tryLock = async () => ((await tx.execute(sql`select pg_try_advisory_xact_lock(${ADVISORY_KEY}) as ok`)) as unknown as Array<{ ok: boolean }>)[0]?.ok === true;
        if (prio === "montage") {
          await tx.execute(sql`select pg_advisory_xact_lock_shared(${PRIORITY_KEY})`);
          while (!(await tryLock())) {
            if (ac.signal.aborted) throw new WhisperAborted("ABORTED");
            await sleep(Math.min(opts.pollMs ?? 250, 250), ac.signal);
          }
        } else {
          let yieldFrom: number | null = null;
          for (;;) {
            if (ac.signal.aborted) throw new WhisperAborted("ABORTED");
            const waiting = localInteractiveWaiting() || (await interactiveWaiting(tx));
            if (waiting) yieldFrom ??= Date.now(); else yieldFrom = null;
            const yielded = yieldFrom !== null && Date.now() - yieldFrom < (opts.maxYieldMs ?? BACKGROUND_MAX_YIELD_MS);
            if (!yielded && (await tryLock())) break;
            await sleep(opts.pollMs ?? 4000, ac.signal);
          }
        }
        opts.onWait?.(Date.now() - t0);
        if (!watchPreempt) return fn(ac.signal);
        // a person started waiting while the background runs: tell `fn` to stop (it kills whisper.cpp); the file is tried again later
        let checking = false;
        const timer = setInterval(() => {
          if (checking || ac.signal.aborted) return;
          checking = true;
          void (async () => {
            try { if (localInteractiveWaiting() || (await db().transaction((t2) => interactiveWaiting(t2)))) ac.abort(new WhisperAborted("PREEMPTED")); }
            catch { /* a failed check never stops the run */ } finally { checking = false; }
          })();
        }, Math.min(opts.pollMs ?? 1000, 1000));
        try { return await fn(ac.signal); } finally { clearInterval(timer); }
      });
    } finally { releaseLocal(); }
  } finally { outer?.removeEventListener("abort", onOuter); }
}

/**
 * A person waits for this whole job (the server montage build, 10.12: 9 min for a 13 s reel): the PRIORITY key is held shared from start to
 * end, not only while whisper runs — the background pool transcription does not start a file meanwhile and a running one is stopped (it
 * took the 2 cores the build's ffmpeg and whisper need). Without the database lock (tests, WHISPER_NO_DB_LOCK) `fn` just runs.
 */
export async function whileInteractive<T>(fn: () => Promise<T>): Promise<T> {
  if (process.env.WHISPER_NO_DB_LOCK === "1") return fn();
  let held: (() => void) | null = null;
  let lockTx: Promise<unknown> | null = null;
  try {
    const { db } = await import("@/lib/db");
    const { sql } = await import("drizzle-orm");
    const ready = new Promise<void>((ok, fail) => {
      lockTx = db().transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock_shared(${PRIORITY_KEY})`);
        ok();
        await new Promise<void>((release) => { held = release; });
      }).catch((e) => { fail(e); });
    });
    await ready;
  } catch { held = null; /* no database lock: the build still runs (the background then only yields while whisper waits) */ }
  try { return await fn(); }
  finally { (held as (() => void) | null)?.(); await (lockTx as Promise<unknown> | null)?.catch(() => undefined); }
}

/** 16 kHz mono float samples → words. `language`: "auto" detects it. One whisper run at a time (montage priority, see `withWhisperSlot`). */
export const whisperWords = (samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en" = "auto", prio: WhisperPriority = "montage") =>
  withWhisperSlot(prio, (signal) => whisperWordsRaw(samples, rate, language, { signal }));

/**
 * Decoding flags (08.12, a loop «ka varu,» ×100 in captions), as a production Whisper setup:
 *  - `-mc 0`: no text of the previous window conditions the next (a loop cannot carry over);
 *  - temperature fallback on (whisper.cpp's entropy threshold 2.4 ≈ the compression-ratio check, log-prob −1.0, +0.2 per try);
 *  - `-nth 0.6`: a window that is most likely not speech gives no text;
 *  - greedy by default (fast); `beam` = beam search 5 (the re-recognition of a result the loop guard rejected).
 */
export function whisperDecodeArgs(beam: boolean): string[] {
  return ["-bs", beam ? "5" : "1", "-bo", beam ? "5" : "1", "-mc", "0", "-et", "2.4", "-lpt", "-1.0", "-tp", "0.2", "-nth", "0.6"];
}

/** Seconds per piece / encoder window of each model, measured by every run in this process (whisper-plan.ts picks the model by it). */
let pace: Pace = {};
export const measuredPace = (): Pace => ({ ...pace });
/** tests */
export const resetPace = (p: Pace = {}) => { pace = { ...p }; };

async function fastModelAvailable(): Promise<boolean> {
  try { await access(WHISPER_FAST_MODEL, constants.R_OK); return true; } catch { return false; }
}

export type WhisperRawOpts = { beam?: boolean; onProgress?: (p: number) => void;
  /** the hard limit: one process of a short clip; the whole clip of a long one (its decoded pieces are returned before it) */
  timeoutMs?: number; signal?: AbortSignal;
  /** every whisper.cpp pass with its wall time (detection / greedy / beam retry of a loop): the build journal says where the time went */
  log?: (line: string) => void;
  /** long clip, a person waits: the whole clip within this (whisper-plan.ts: turbo while the measured pace allows, then the fast model) */
  budgetMs?: number;
  /** long clip: pieces decoded before (a stopped background run / an earlier build) — the run goes on from `upTo` */
  resume?: { upTo: number; words: LongWord[] } | null;
  /** long clip: after each piece (the caller stores the words so far: a stop never loses them) */
  onPiece?: (upTo: number, words: LongWord[]) => void | Promise<void> };

export type WhisperRawResult = { words: LocalWord[]; language: string | null; unrecognised?: GuardSpan[];
  /** long clip: how many pieces each model decoded */
  tiers?: { best: number; fast: number; failed: number } };

/**
 * The recognition itself, without the slot (callers hold `withWhisperSlot`).
 * Up to LONG.minSec (60 s): one greedy turbo pass (a 71 s clip on 2 cores in about a minute); the words pass the loop guard
 * (lib/montage/asr-guard.ts), and only the stretches it flags are decoded again with beam search (08.12: beam 5 over a whole clip sat at
 * «93%» for 6+ minutes). Longer (12.12, a 4:19 reel: zero captions after 18.5 min): pieces at pauses, the model per piece by the budget
 * and the measured pace, every decoded piece kept (`whisper-plan.ts`). `onProgress` 0..1; `timeoutMs` stops it.
 */
export async function whisperWordsRaw(samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en" = "auto", opts: WhisperRawOpts = {}): Promise<WhisperRawResult> {
  if (samples.length / rate > LONG.minSec && !opts.beam) return whisperLongRaw(samples, rate, language, opts);
  let lang = language;
  const r = await guardedDecode(async (beam, span) => {
    const from = span ? Math.max(0, Math.floor(span.start * rate)) : 0, to = span ? Math.min(samples.length, Math.ceil(span.end * rate)) : samples.length;
    const r = await whisperDecode(samples.subarray(from, to), rate, lang, beam, span ? undefined : opts.onProgress, opts.timeoutMs, WHISPER_MODEL, opts.signal, opts.log);
    if (r.language === "lv" || r.language === "ru" || r.language === "en") lang = r.language; // the retry keeps the detected language
    const off = from / rate;
    return { ...r, words: r.words.map((w) => ({ ...w, start: +(w.start + off).toFixed(3), end: +(w.end + off).toFixed(3) })) };
  }, samples.length / rate, Boolean(opts.beam), opts.log);
  // a stopped run is never a result (the loop guard's retries swallow their own errors)
  if (opts.signal?.aborted) throw opts.signal.reason instanceof WhisperAborted ? opts.signal.reason : new WhisperAborted("ABORTED");
  return r;
}

/** A long clip in pieces (whisper-plan.ts decodeLong): turbo / the fast model per piece, the loop guard on each piece (no beam retries). */
async function whisperLongRaw(samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en", opts: WhisperRawOpts): Promise<WhisperRawResult> {
  const duration = samples.length / rate;
  const { whisperTimeoutMs } = await import("./whisper-timeout");
  const hardMs = opts.timeoutMs ?? whisperTimeoutMs(duration);
  let lang: "auto" | "lv" | "ru" | "en" = language;
  // one language for the whole clip, detected once on its first window (never per piece)
  if (lang === "auto") lang = await detectLanguage(samples.subarray(0, Math.min(samples.length, 30 * rate)), rate, WHISPER_MODEL, opts.signal, opts.log);
  const fast = await fastModelAvailable();
  const r = await decodeLong({
    pcm: samples, rate, hardMs, budgetMs: opts.budgetMs, pace, fastAvailable: fast, resume: opts.resume, signal: opts.signal, log: opts.log,
    onProgress: opts.onProgress,
    onPiece: async (upTo, words, p) => { pace = p; await opts.onPiece?.(upTo, words); },
    run: async (piece, tier: ModelTier, timeoutMs) => {
      const part = samples.subarray(Math.floor(piece.start * rate), Math.min(samples.length, Math.ceil(piece.end * rate)));
      const r = await whisperDecode(part, rate, lang, false, opts.onProgress ? (p) => opts.onProgress!(Math.min(0.99, (piece.start + p * (piece.end - piece.start)) / duration)) : undefined,
        timeoutMs, tier === "best" ? WHISPER_MODEL : WHISPER_FAST_MODEL, opts.signal, opts.log, { noPace: true });
      // a loop inside a piece is dropped (no beam retry on a long clip: the time goes to the rest of the clip)
      const g = guardWords(r.words, { duration: piece.end - piece.start });
      if (g.significant) opts.log?.(`long speech: piece ${piece.start.toFixed(1)}–${piece.end.toFixed(1)} s — loop guard dropped ${g.dropped} word(s)`);
      return { words: g.words, language: r.language };
    },
  });
  pace = r.pace;
  if (opts.signal?.aborted) throw opts.signal.reason instanceof WhisperAborted ? opts.signal.reason : new WhisperAborted("ABORTED");
  return { words: r.words, language: lang, tiers: r.tiers, ...(r.unrecognised.length ? { unrecognised: r.unrecognised } : {}) };
}

/**
 * Acoustic word times only (the caption aligner, acoustic-align.ts): one greedy run of a small model with DTW token times, in the given
 * language, no loop-guard retries (the text is not used, only where the words are). Without the slot: callers hold `withWhisperSlot`.
 */
export const whisperTimesRaw = (samples: Float32Array, rate: number, language: "lv" | "ru" | "en", model: string, opts: { timeoutMs?: number; onProgress?: (p: number) => void; signal?: AbortSignal } = {}) =>
  whisperDecode(samples, rate, language, false, opts.onProgress, opts.timeoutMs, model, opts.signal);

/**
 * How much audio the beam-5 retry of flagged stretches may decode again (beam ≈ 3–5× slower than greedy on 2 cores): at most a fifth of the
 * clip and never under 20 s, at most `RETRY_MAX_SPANS` stretches (each is one more model load). 12.12: a 4:19 reel re-decoded WHOLE with
 * beam 5 after greedy — 4 min became 20+, the build sat at «speech». A clip is re-decoded whole only when it is short. Pure numbers.
 */
export const RETRY = { shareOfClip: 0.2, minSec: 20, maxSpans: 4, wholeClipMaxSec: 60 } as const;
export const retryBudgetSec = (duration: number) => Math.max(RETRY.minSec, duration * RETRY.shareOfClip);

/**
 * Decode (greedy) → loop guard → only the flagged stretches (±0.5 s) decoded again with beam search, their words put in place →
 * guarded again. A whole-clip flag (no spans) re-decodes a SHORT clip only (≤ RETRY.wholeClipMaxSec). The retries are bounded
 * (`retryBudgetSec`, `RETRY.maxSpans`): the worst stretches first, the rest keep the greedy words (logged). Never a second full pass of
 * a long clip. Pure apart from `decode`.
 */
export async function guardedDecode(decode: (beam: boolean, span?: GuardSpan) => Promise<{ words: LocalWord[]; language: string | null }>, duration: number, beam = false, log?: (line: string) => void): Promise<{ words: LocalWord[]; language: string | null; unrecognised?: GuardSpan[]; retried?: GuardSpan[] }> {
  const first = await decode(beam);
  const g = guardWords(first.words, { duration });
  if (!g.significant || beam) return { words: g.words, language: first.language, ...(g.spans.length ? { unrecognised: g.spans } : {}) };
  if (!g.spans.length) {
    if (duration > RETRY.wholeClipMaxSec) { log?.(`loop guard: whole ${duration.toFixed(0)} s flagged — not decoded again (too long for beam 5), greedy words kept`); return { words: g.words, language: first.language }; }
    const again = await decode(true).catch(() => null);
    const g2 = again ? guardWords(again.words, { duration }) : null;
    const use = again && g2 && (!g2.significant || g2.dropped < g.dropped) ? g2 : g;
    return { words: use.words, language: first.language, retried: [{ start: 0, end: duration }], ...(use.spans.length ? { unrecognised: use.spans } : {}) };
  }
  const all = g.spans.map((s) => ({ start: Math.max(0, s.start - 0.5), end: Math.min(duration, s.end + 0.5) }));
  // the longest stretches first (the most words at stake), within the budget; the rest keep the greedy words
  let budget = retryBudgetSec(duration);
  const spans: GuardSpan[] = [], skipped: GuardSpan[] = [];
  for (const sp of [...all].sort((a, b) => (b.end - b.start) - (a.end - a.start))) {
    const len = sp.end - sp.start;
    if (spans.length < RETRY.maxSpans && len <= budget) { spans.push(sp); budget -= len; } else skipped.push(sp);
  }
  spans.sort((a, b) => a.start - b.start);
  if (skipped.length) log?.(`loop guard: ${skipped.length} flagged stretch(es) (${skipped.reduce((n, s) => n + s.end - s.start, 0).toFixed(0)} s) over the beam budget ${retryBudgetSec(duration).toFixed(0)} s — greedy words kept there`);
  let words = g.words;
  const left: GuardSpan[] = [...skipped];
  for (const sp of spans) {
    const again = await decode(true, sp).catch(() => null);
    const g2 = again ? guardWords(again.words, { duration }) : null;
    if (g2 && g2.words.length && !g2.significant) words = fillSpans(words, [sp], g2.words);
    else left.push(sp);
  }
  left.sort((a, b) => a.start - b.start);
  return { words, language: first.language, retried: spans, ...(left.length ? { unrecognised: left } : {}) };
}

/** The DTW alignment-heads preset of a ggml model file (whisper.cpp `-dtw`): «ggml-base-q5_1.bin» → «base». */
export function dtwPresetOf(model: string): string {
  const m = /ggml-(tiny|base|small|medium|large-v3-turbo|large-v3|large-v2|large-v1)(\.en)?(?:-q\d_\d)?\.bin$/u.exec(path.basename(model));
  if (!m) return "large.v3.turbo";
  return m[1].replace(/-/gu, ".") + (m[2] ?? "");
}

/** The language of a clip (lv / ru / en; anything else → lv) from whisper.cpp's own detection on its first window. */
async function detectLanguage(samples: Float32Array, rate: number, model: string, signal?: AbortSignal, log?: (line: string) => void): Promise<"lv" | "ru" | "en"> {
  const base = path.join(tmpdir(), `wh-${randomUUID()}`), wav = `${base}.wav`;
  await writeFile(wav, Buffer.from(encodeWav16(samples)));
  try {
    const t0 = Date.now();
    const out = await run(WHISPER_BIN, ["-m", model, "-f", wav, "-l", "auto", "-dl", "-t", String(whisperThreads()), "-np"], { signal }).catch((e) => { if (e instanceof WhisperAborted) throw e; return ""; });
    const m = /auto-detected language:\s*([a-z]{2})/u.exec(out);
    const lang = m && (m[1] === "lv" || m[1] === "ru" || m[1] === "en") ? m[1] : "lv";
    log?.(`whisper ${path.basename(model).replace(/^ggml-|\.bin$/gu, "")}: language detection (no «Язык видео» given) → ${lang}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return lang;
  } finally { await rm(wav, { force: true }); }
}

async function whisperDecode(samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en", beam: boolean, onProgress?: (p: number) => void, timeoutMs?: number, model = WHISPER_MODEL, signal?: AbortSignal, log?: (line: string) => void, o: { noPace?: boolean } = {}): Promise<{ words: LocalWord[]; language: string | null }> {
  if (rate !== 16_000) throw new Error("whisper needs 16 kHz");
  const sec = (samples.length / rate).toFixed(1), name = path.basename(model).replace(/^ggml-|\.bin$/gu, "");
  const base = path.join(tmpdir(), `wh-${randomUUID()}`);
  const wav = `${base}.wav`;
  await writeFile(wav, Buffer.from(encodeWav16(samples)));
  try {
    // one language for the whole clip: «auto» decided per 30 s window and mixed Russian/English garbage into Latvian speech
    const lang: string = language === "auto" ? await detectLanguage(samples.subarray(0, Math.min(samples.length, 30 * rate)), rate, model, signal, log) : language;
    const t1 = Date.now();
    await run(WHISPER_BIN, ["-m", model, "-f", wav, "-l", lang, "-t", String(whisperThreads()),
      ...whisperDecodeArgs(beam), "-dtw", dtwPresetOf(model), "-ojf", "-of", base, "-np", ...(onProgress ? ["-pp"] : [])], { onProgress, timeoutMs, signal });
    const wall = (Date.now() - t1) / 1000;
    log?.(`whisper ${name}: ${beam ? "beam 5" : "greedy"} ${lang} on ${sec} s of sound, ${whisperThreads()} threads — ${wall.toFixed(1)} s (model load + decode)`);
    // this box's pace per encoder window (the long-clip plan picks its model by it); a piece of a long clip is measured by decodeLong
    const tier: ModelTier | null = model === WHISPER_MODEL ? "best" : model === WHISPER_FAST_MODEL ? "fast" : null;
    if (tier && !beam && !o.noPace) pace = nextPace(pace, tier, wall / Math.max(1, Math.ceil(samples.length / rate / 30)));
    const j = JSON.parse(await readFile(`${base}.json`, "utf8")) as WhisperJson;
    const r = wordsFromWhisperTokens(j) ?? wordsFromWhisperJson(j);
    return { ...r, language: lang === "auto" ? r.language : lang };
  } finally {
    await rm(wav, { force: true }); await rm(`${base}.json`, { force: true });
  }
}

/** All cores by default (the server does nothing else while a clip is recognised); WHISPER_THREADS overrides. */
function whisperThreads(): number {
  const env = Number(process.env.WHISPER_THREADS);
  if (Number.isFinite(env) && env > 0) return env;
  return Math.max(2, Math.min(8, cpus().length));
}

/** Running whisper-cli processes (each leads its own process group): killed with the process, so none outlives the slot / the lock. */
const children = new Set<number>();
export function killWhisperChildren() {
  for (const pid of children) { try { process.kill(-pid, "SIGKILL"); } catch { /* already gone */ } }
  children.clear();
}
process.on("exit", killWhisperChildren);

/** whisper.cpp's `-pp` lines («… progress =  45%») → 0..1; null for any other line. */
export function whisperProgress(chunk: string): number | null {
  const all = [...chunk.matchAll(/progress\s*=\s*(\d{1,3})\s*%/gu)];
  return all.length ? Math.min(1, Number(all[all.length - 1][1]) / 100) : null;
}

function run(bin: string, args: string[], o: { onProgress?: (p: number) => void; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) { reject(o.signal.reason instanceof WhisperAborted ? o.signal.reason : new WhisperAborted("ABORTED")); return; }
    const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
    if (p.pid) children.add(p.pid);
    p.on("close", () => { if (p.pid) children.delete(p.pid); });
    const kill = () => { try { if (p.pid) process.kill(-p.pid, "SIGKILL"); } catch { p.kill("SIGKILL"); } };
    let err = "";
    let timedOut = false;
    let aborted: WhisperAborted | null = null;
    const onAbort = () => { aborted = o.signal?.reason instanceof WhisperAborted ? o.signal.reason : new WhisperAborted("ABORTED"); kill(); };
    o.signal?.addEventListener("abort", onAbort, { once: true });
    p.stderr.on("data", (d: Buffer) => { const t = d.toString(); err = (err + t).slice(-2000); const pr = o.onProgress ? whisperProgress(t) : null; if (pr !== null) o.onProgress!(pr); });
    const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs ?? 20 * 60_000);
    p.on("error", (e) => { clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer); o.signal?.removeEventListener("abort", onAbort);
      if (aborted) reject(aborted); else if (code === 0) resolve(err); else reject(new Error(timedOut ? "WHISPER_TIMEOUT" : `whisper exited ${code}: ${err.slice(-300)}`));
    });
  });
}

export function encodeWav16(samples: Float32Array): Uint8Array {
  const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16_000, true); v.setUint32(28, 32_000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Uint8Array(buf);
}
