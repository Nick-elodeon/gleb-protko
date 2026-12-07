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

/** 16 kHz mono float samples → words. `language`: "auto" detects it. Runs one whisper process (2 threads). */
export async function whisperWords(samples: Float32Array, rate: number, language: "auto" | "lv" | "ru" | "en" = "auto"): Promise<{ words: LocalWord[]; language: string | null }> {
  if (rate !== 16_000) throw new Error("whisper needs 16 kHz");
  const base = path.join(tmpdir(), `wh-${randomUUID()}`);
  const wav = `${base}.wav`;
  await writeFile(wav, Buffer.from(encodeWav16(samples)));
  try {
    // one language for the whole clip: «auto» decided per 30 s window and mixed Russian/English garbage into Latvian speech
    let lang: string = language;
    if (language === "auto") {
      const log = await run(WHISPER_BIN, ["-m", WHISPER_MODEL, "-f", wav, "-l", "auto", "-dl", "-t", String(whisperThreads()), "-np"]).catch(() => "");
      const m = /auto-detected language:\s*([a-z]{2})/u.exec(log);
      lang = m && ["lv", "ru", "en"].includes(m[1]) ? m[1] : "lv";
    }
    await run(WHISPER_BIN, ["-m", WHISPER_MODEL, "-f", wav, "-l", lang, "-t", String(whisperThreads()),
      "-bs", "1", "-bo", "1", "-dtw", "large.v3.turbo", "-ojf", "-of", base, "-np"]);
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

function run(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    const timer = setTimeout(() => p.kill("SIGKILL"), 20 * 60_000);
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => { clearTimeout(timer); if (code === 0) resolve(err); else reject(new Error(`whisper exited ${code}: ${err.slice(-300)}`)); });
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
