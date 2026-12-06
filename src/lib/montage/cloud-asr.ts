// Copied from Social Assist src/lib/montage/cloud-asr.ts (CAP1, 07.12); panel: the route is per video project, Polar needs `consent`.
import { alignScript } from './align';
import { CLOUD_ASR_CHUNK_MAX_SEC, CLOUD_ASR_CHUNK_TARGET_SEC, CLOUD_ASR_MAX_VIDEO_SEC, CLOUD_ASR_SAMPLE_RATE } from './cloud-asr-shared';
import type { Word } from './types';
import { estimateWordTimings, speechRegions } from './vad-timings';

// CAP1: accurate caption text. On-device Whisper gives the word timings; a speech model hears the same audio (short mono WAV
// pieces) and writes the words right; alignScript puts the right words on Whisper's timings. Any failure keeps Whisper's words.

/** Panel: the video project the audio belongs to (its business decides the brand context and the Polar consent rule); `consent`: the person ticked that the speech may go to the AI (required for Polar). */
export type CloudAsrConfig = { projectId: string; consent?: boolean };
export type CloudAsrChunk = { start: number; end: number };

/** Mono 16-bit PCM WAV with the canonical 44-byte header (what the route accepts). */
export function encodeWav(samples: Float32Array, sampleRate = CLOUD_ASR_SAMPLE_RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2), view = new DataView(out.buffer);
  const tag = (at: number, text: string) => { for (let i = 0; i < 4; i++) out[at + i] = text.charCodeAt(i); };
  tag(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  tag(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) { const v = Math.max(-1, Math.min(1, samples[i])); view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
  return out;
}

/**
 * Cuts the recording into pieces of about 75 s (never over 100 s) at the longest pause between recognised words,
 * so no word is split between two requests.
 */
export function planChunks(words: Word[], totalSec: number): CloudAsrChunk[] {
  const chunks: CloudAsrChunk[] = [];
  let cur = 0;
  while (totalSec - cur > CLOUD_ASR_CHUNK_MAX_SEC) {
    const lo = cur + CLOUD_ASR_CHUNK_TARGET_SEC - 20, hi = cur + CLOUD_ASR_CHUNK_MAX_SEC - 5;
    let cut = cur + CLOUD_ASR_CHUNK_TARGET_SEC, widest = 0;
    for (let i = 0; i + 1 < words.length; i++) {
      const gap = words[i + 1].start - words[i].end, mid = words[i].end + gap / 2;
      if (mid >= lo && mid <= hi && gap > widest) { widest = gap; cut = mid; }
    }
    chunks.push({ start: cur, end: cut }); cur = cut;
  }
  chunks.push({ start: cur, end: totalSec });
  return chunks;
}

const tokenCount = (text: string) => text.split(/\s+/u).filter(t => /[\p{L}\p{N}]/u.test(t)).length;

/** A piece is trusted only when the answer has about as many words as Whisper heard: guards against truncated or invented text. */
export const plausibleText = (text: string, heardWords: number) => {
  const n = tokenCount(text);
  return n >= 2 && n >= heardWords * 0.4 && n <= heardWords * 2.5 + 3;
};

export type TranscriptRequest = { audio: Uint8Array; language: string; draft: string; partIndex: number; partCount: number; signal?: AbortSignal };

export async function requestTranscript(config: CloudAsrConfig, brandId: string, terms: string[], req: TranscriptRequest, fetchImpl: typeof fetch = fetch): Promise<string> {
  const form = new FormData();
  form.set('audio', new Blob([req.audio as BlobPart], { type: 'audio/wav' }), 'speech.wav');
  void brandId; if (config.consent) form.set('consent', '1');
  form.set('language', req.language); form.set('draft', req.draft);
  form.set('terms', JSON.stringify(terms.slice(0, 60))); form.set('partIndex', String(req.partIndex)); form.set('partCount', String(req.partCount));
  const timeout = AbortSignal.timeout(75_000);
  const response = await fetchImpl(`/api/video/projects/${encodeURIComponent(config.projectId)}/transcript`, {
    method: 'POST', body: form, signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout,
  });
  if (!response.ok) {
    const failure = await response.json().catch(() => null) as { error?: unknown } | null;
    if (failure?.error === 'TRANSCRIPT_UNAVAILABLE' || failure?.error === 'AI_BUDGET_EXCEEDED') throw new Error('TRANSCRIPT_UNAVAILABLE');
    throw new Error(`TRANSCRIPT_HTTP_${response.status}`);
  }
  const data = await response.json().catch(() => null) as { text?: unknown } | null;
  if (!data || typeof data.text !== 'string') throw new Error('TRANSCRIPT_BAD_ANSWER');
  return data.text;
}

/**
 * Speed: a recording that fits one piece (most Reels) is sent for accurate text as soon as its audio is decoded,
 * in parallel with on-device recognition, without the draft hint. Null = longer recordings (they need Whisper's pauses to be cut).
 * Never rejects: a failure resolves to null and the piece is then requested the usual way.
 */
export function startEarlyTranscript(waveform: Float32Array, options: { config: CloudAsrConfig; brandId: string; language: string; terms?: string[]; signal?: AbortSignal; fetchImpl?: typeof fetch }): Promise<string | null> | null {
  const seconds = waveform.length / CLOUD_ASR_SAMPLE_RATE;
  if (seconds < 1 || seconds > CLOUD_ASR_CHUNK_MAX_SEC) return null;
  return requestTranscript(options.config, options.brandId, options.terms ?? [], {
    audio: encodeWav(waveform), language: options.language, draft: '', partIndex: 0, partCount: 1, signal: options.signal,
  }, options.fetchImpl).catch(() => null);
}

export type RefineResult = { words: Word[]; refined: number; total: number };

/**
 * Replaces Whisper's text with the accurate text, piece by piece, keeping Whisper's timings.
 * A piece that fails or looks wrong keeps its Whisper words. Returns null when nothing could be refined.
 */
export async function refineCaptionWords(
  heard: Word[], waveform: Float32Array,
  options: { config: CloudAsrConfig; brandId: string; language: string; terms?: string[]; signal?: AbortSignal; onStep?: (done: number, total: number) => void; fetchImpl?: typeof fetch; concurrency?: number; /** startEarlyTranscript's answer for a one-piece recording */ early?: Promise<string | null> | null },
): Promise<RefineResult | null> {
  const seconds = waveform.length / CLOUD_ASR_SAMPLE_RATE;
  if (!heard.length || seconds < 1 || seconds > CLOUD_ASR_MAX_VIDEO_SEC + 5) return null;
  const chunks = planChunks(heard, seconds);
  const pieces = chunks.map(c => ({ chunk: c, words: [] as Word[] }));
  for (const w of heard) {
    const mid = (w.start + w.end) / 2;
    const target = pieces.find(p => mid < p.chunk.end) ?? pieces[pieces.length - 1];
    target.words.push(w);
  }
  const results: Array<Word[] | null> = pieces.map(() => null);
  let next = 0, done = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= pieces.length) return;
      const { chunk, words } = pieces[index];
      try {
        if (options.signal?.aborted) return;
        if (words.length >= 2) {
          const earlyText = pieces.length === 1 && options.early ? await options.early : null;
          if (options.signal?.aborted) return;
          if (earlyText !== null && plausibleText(earlyText, words.length)) { results[index] = alignScript(words, earlyText).words; options.onStep?.(++done, pieces.length); continue; }
          const samples = waveform.subarray(Math.floor(chunk.start * CLOUD_ASR_SAMPLE_RATE), Math.min(waveform.length, Math.ceil(chunk.end * CLOUD_ASR_SAMPLE_RATE)));
          const text = await requestTranscript(options.config, options.brandId, options.terms ?? [], {
            audio: encodeWav(samples), language: options.language, draft: words.map(w => w.text).join(' '), partIndex: index, partCount: pieces.length, signal: options.signal,
          }, options.fetchImpl);
          if (plausibleText(text, words.length)) results[index] = alignScript(words, text).words;
        }
      } catch { /* this piece keeps its on-device words */ }
      options.onStep?.(++done, pieces.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 2, pieces.length)) }, worker));
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const refined = results.filter(Boolean).length;
  if (!refined) return null;
  const words = pieces.flatMap((p, i) => results[i] ?? p.words).map((w, i) => ({ ...w, id: i }));
  return { words, refined, total: pieces.length };
}

/**
 * CAP-IOS: pieces for a recording with no Whisper words: cut at the longest pause between spoken stretches found by loudness
 * (the same rule as planChunks, the stretches stand in for words).
 */
export function planChunksBySilence(waveform: Float32Array, sampleRate = CLOUD_ASR_SAMPLE_RATE): CloudAsrChunk[] {
  const seconds = waveform.length / sampleRate;
  if (seconds <= CLOUD_ASR_CHUNK_MAX_SEC) return [{ start: 0, end: seconds }];
  const stretches = speechRegions(waveform, sampleRate).map((r, i): Word => ({ id: i, text: '', start: r.start, end: r.end }));
  return planChunks(stretches, seconds);
}

/**
 * CAP-IOS: captions on a device without WebGPU (iPhone Safari and the like) or when on-device recognition failed.
 * The text of every piece comes from the cloud (as in CAP1, without a draft); word timings are estimated from the audio
 * loudness (estimateWordTimings). A piece whose request fails has no captions; when every piece fails it is an error
 * (CLOUD_CAPTIONS_FAILED, or CLOUD_CAPTIONS_UNAVAILABLE when the server says recognition cannot serve now), so the person sees a retry message instead of a silent empty project.
 */
export async function cloudCaptionWords(
  waveform: Float32Array,
  options: { config: CloudAsrConfig; brandId: string; language: string; terms?: string[]; signal?: AbortSignal; onStep?: (done: number, total: number) => void; fetchImpl?: typeof fetch; concurrency?: number; /** startEarlyTranscript's answer for a one-piece recording */ early?: Promise<string | null> | null },
): Promise<Word[]> {
  const seconds = waveform.length / CLOUD_ASR_SAMPLE_RATE;
  if (seconds > CLOUD_ASR_MAX_VIDEO_SEC + 5) throw new Error('CLOUD_CAPTIONS_TOO_LONG');
  if (seconds < 0.3) return [];
  const chunks = planChunksBySilence(waveform);
  const texts: Array<string | null> = chunks.map(() => null);
  let next = 0, done = 0, unavailable = false;
  const worker = async () => {
    for (;;) {
      const index = next++;
      if (index >= chunks.length) return;
      if (options.signal?.aborted) return;
      const chunk = chunks[index];
      try {
        const early = chunks.length === 1 && options.early ? await options.early : null;
        if (early !== null) texts[index] = early;
        else {
          const samples = waveform.subarray(Math.floor(chunk.start * CLOUD_ASR_SAMPLE_RATE), Math.min(waveform.length, Math.ceil(chunk.end * CLOUD_ASR_SAMPLE_RATE)));
          texts[index] = await requestTranscript(options.config, options.brandId, options.terms ?? [], {
            audio: encodeWav(samples), language: options.language, draft: '', partIndex: index, partCount: chunks.length, signal: options.signal,
          }, options.fetchImpl);
        }
      } catch (error) {
        if (options.signal?.aborted) return;
        if (error instanceof Error && error.message === 'TRANSCRIPT_UNAVAILABLE') unavailable = true;
        console.warn('montage cloud captions: piece failed', index, error);
      }
      options.onStep?.(++done, chunks.length);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 2, chunks.length)) }, worker));
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  if (texts.every(t => t === null)) throw new Error(unavailable ? 'CLOUD_CAPTIONS_UNAVAILABLE' : 'CLOUD_CAPTIONS_FAILED');
  return estimateWordTimings(waveform, CLOUD_ASR_SAMPLE_RATE, chunks, texts.map(t => t ?? ''));
}
