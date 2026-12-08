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

export const WHISPER_BIN = process.env.WHISPER_BIN ?? "/usr/local/bin/whisper-cli";
export const WHISPER_MODEL = process.env.WHISPER_MODEL ?? "/opt/whisper/ggml-large-v3-turbo-q5_0.bin";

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

export type WhisperPriority = "montage" | "background";

/** In this process: at most one whisper run at a time; montage requests are served before the background ones. */
const slot: { busy: boolean; waiting: Array<{ prio: WhisperPriority; go: () => void }> } = { busy: false, waiting: [] };
const ADVISORY_KEY = 7_340_017; // one whisper.cpp for the whole server: the worker (background) and the web process (montage) share this key

function releaseLocal() {
  const next = slot.waiting.findIndex((w) => w.prio === "montage");
  const [w] = slot.waiting.splice(next >= 0 ? next : 0, 1);
  if (w) w.go(); else slot.busy = false;
}

/**
 * Never two whisper.cpp processes at once (7 GB server): an in-process priority queue (montage first) and, across the web and worker
 * processes, a Postgres advisory lock held in a transaction while `fn` runs. The background job only TRIES the advisory lock (every few
 * seconds), so a montage that waits for it always gets it first; the montage waits on the lock itself.
 */
export async function withWhisperSlot<T>(prio: WhisperPriority, fn: () => Promise<T>, opts: { pollMs?: number; useDb?: boolean } = {}): Promise<T> {
  if (slot.busy) await new Promise<void>((go) => slot.waiting.push({ prio, go }));
  else slot.busy = true;
  try {
    if (opts.useDb === false || process.env.WHISPER_NO_DB_LOCK === "1") return await fn();
    const { db } = await import("@/lib/db");
    const { sql } = await import("drizzle-orm");
    return await db().transaction(async (tx) => {
      if (prio === "montage") await tx.execute(sql`select pg_advisory_xact_lock(${ADVISORY_KEY})`);
      else for (;;) {
        const r = await tx.execute(sql`select pg_try_advisory_xact_lock(${ADVISORY_KEY}) as ok`) as unknown as Array<{ ok: boolean }>;
        if (r[0]?.ok) break;
        await new Promise((res) => setTimeout(res, opts.pollMs ?? 4000));
      }
      return fn();
    });
  } finally { releaseLocal(); }
}

/** 16 kHz mono float samples → words. `language`: "auto" detects it. One whisper run at a time (montage priority, see `withWhisperSlot`). */
export const whisperWords = (samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en" = "auto", prio: WhisperPriority = "montage") =>
  withWhisperSlot(prio, () => whisperWordsRaw(samples, rate, language));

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

/**
 * The recognition itself, without the slot (callers hold `withWhisperSlot`). Greedy (fast: a 71 s clip on 2 cores in about a minute);
 * the words pass the loop guard (lib/montage/asr-guard.ts), and only the stretches it flags are decoded again with beam search (08.12:
 * beam 5 over a whole clip sat at «93%» for 6+ minutes). `onProgress` 0..1 from whisper.cpp's own progress; `timeoutMs` stops it.
 */
export async function whisperWordsRaw(samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en" = "auto", opts: { beam?: boolean; onProgress?: (p: number) => void; timeoutMs?: number } = {}): Promise<{ words: LocalWord[]; language: string | null; unrecognised?: GuardSpan[] }> {
  let lang = language;
  return guardedDecode(async (beam, span) => {
    const from = span ? Math.max(0, Math.floor(span.start * rate)) : 0, to = span ? Math.min(samples.length, Math.ceil(span.end * rate)) : samples.length;
    const r = await whisperDecode(samples.subarray(from, to), rate, lang, beam, span ? undefined : opts.onProgress, opts.timeoutMs);
    if (r.language === "lv" || r.language === "ru" || r.language === "en") lang = r.language; // the retry keeps the detected language
    const off = from / rate;
    return { ...r, words: r.words.map((w) => ({ ...w, start: +(w.start + off).toFixed(3), end: +(w.end + off).toFixed(3) })) };
  }, samples.length / rate, Boolean(opts.beam));
}

/**
 * Acoustic word times only (the caption aligner, acoustic-align.ts): one greedy run of a small model with DTW token times, in the given
 * language, no loop-guard retries (the text is not used, only where the words are). Without the slot: callers hold `withWhisperSlot`.
 */
export const whisperTimesRaw = (samples: Float32Array, rate: number, language: "lv" | "ru" | "en", model: string, opts: { timeoutMs?: number; onProgress?: (p: number) => void } = {}) =>
  whisperDecode(samples, rate, language, false, opts.onProgress, opts.timeoutMs, model);

/**
 * Decode (greedy) → loop guard → only the flagged stretches (±0.5 s) decoded again with beam search, their words put in place →
 * guarded again. A whole-clip flag (compression ratio, no spans) re-decodes the clip. Pure apart from `decode`.
 */
export async function guardedDecode(decode: (beam: boolean, span?: GuardSpan) => Promise<{ words: LocalWord[]; language: string | null }>, duration: number, beam = false): Promise<{ words: LocalWord[]; language: string | null; unrecognised?: GuardSpan[]; retried?: GuardSpan[] }> {
  const first = await decode(beam);
  const g = guardWords(first.words, { duration });
  if (!g.significant || beam) return { words: g.words, language: first.language, ...(g.spans.length ? { unrecognised: g.spans } : {}) };
  if (!g.spans.length) {
    const again = await decode(true).catch(() => null);
    const g2 = again ? guardWords(again.words, { duration }) : null;
    const use = again && g2 && (!g2.significant || g2.dropped < g.dropped) ? g2 : g;
    return { words: use.words, language: first.language, retried: [{ start: 0, end: duration }], ...(use.spans.length ? { unrecognised: use.spans } : {}) };
  }
  const spans = g.spans.map((s) => ({ start: Math.max(0, s.start - 0.5), end: Math.min(duration, s.end + 0.5) }));
  let words = g.words;
  const left: GuardSpan[] = [];
  for (const sp of spans) {
    const again = await decode(true, sp).catch(() => null);
    const g2 = again ? guardWords(again.words, { duration }) : null;
    if (g2 && g2.words.length && !g2.significant) words = fillSpans(words, [sp], g2.words);
    else left.push(sp);
  }
  return { words, language: first.language, retried: spans, ...(left.length ? { unrecognised: left } : {}) };
}

/** The DTW alignment-heads preset of a ggml model file (whisper.cpp `-dtw`): «ggml-base-q5_1.bin» → «base». */
export function dtwPresetOf(model: string): string {
  const m = /ggml-(tiny|base|small|medium|large-v3-turbo|large-v3|large-v2|large-v1)(\.en)?(?:-q\d_\d)?\.bin$/u.exec(path.basename(model));
  if (!m) return "large.v3.turbo";
  return m[1].replace(/-/gu, ".") + (m[2] ?? "");
}

async function whisperDecode(samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en", beam: boolean, onProgress?: (p: number) => void, timeoutMs?: number, model = WHISPER_MODEL): Promise<{ words: LocalWord[]; language: string | null }> {
  if (rate !== 16_000) throw new Error("whisper needs 16 kHz");
  const base = path.join(tmpdir(), `wh-${randomUUID()}`);
  const wav = `${base}.wav`;
  await writeFile(wav, Buffer.from(encodeWav16(samples)));
  try {
    // one language for the whole clip: «auto» decided per 30 s window and mixed Russian/English garbage into Latvian speech
    let lang: string = language;
    if (language === "auto") {
      const log = await run(WHISPER_BIN, ["-m", model, "-f", wav, "-l", "auto", "-dl", "-t", String(whisperThreads()), "-np"]).catch(() => "");
      const m = /auto-detected language:\s*([a-z]{2})/u.exec(log);
      lang = m && ["lv", "ru", "en"].includes(m[1]) ? m[1] : "lv";
    }
    await run(WHISPER_BIN, ["-m", model, "-f", wav, "-l", lang, "-t", String(whisperThreads()),
      ...whisperDecodeArgs(beam), "-dtw", dtwPresetOf(model), "-ojf", "-of", base, "-np", ...(onProgress ? ["-pp"] : [])], { onProgress, timeoutMs });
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

function run(bin: string, args: string[], o: { onProgress?: (p: number) => void; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
    if (p.pid) children.add(p.pid);
    p.on("close", () => { if (p.pid) children.delete(p.pid); });
    const kill = () => { try { if (p.pid) process.kill(-p.pid, "SIGKILL"); } catch { p.kill("SIGKILL"); } };
    let err = "";
    let timedOut = false;
    p.stderr.on("data", (d: Buffer) => { const t = d.toString(); err = (err + t).slice(-2000); const pr = o.onProgress ? whisperProgress(t) : null; if (pr !== null) o.onProgress!(pr); });
    const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs ?? 20 * 60_000);
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => { clearTimeout(timer); if (code === 0) resolve(err); else reject(new Error(timedOut ? "WHISPER_TIMEOUT" : `whisper exited ${code}: ${err.slice(-300)}`)); });
  });
}

function encodeWav16(samples: Float32Array): Uint8Array {
  const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVE"); w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 16_000, true); v.setUint32(28, 32_000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
  return new Uint8Array(buf);
}
