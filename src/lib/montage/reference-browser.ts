import { SCENE_CUT_THRESHOLD, SCENE_SAMPLE_WIDTH, histogramDistance, lumaHistogram } from './frame-signals';
import { REFERENCE_MAX_SEC, shotsFromCuts, type MeasuredReference } from './reference-skeleton';

/**
 * MONTAGE-GENRES MG6, browser side. The example file is opened through an object URL and read here; it is never uploaded.
 * What leaves the browser is only the measured numbers and at most six small stills (the same as the genre check does for the main video).
 */
export const REFERENCE_MAX_BYTES = 300 * 1024 * 1024;
export const REFERENCE_MAX_SAMPLES = 120;
export const REFERENCE_STILLS = 6;
export const REFERENCE_STILL_WIDTH = 256;

export class ReferenceReadError extends Error { constructor(readonly code: 'NOT_VIDEO' | 'TOO_LONG' | 'TOO_BIG' | 'UNREADABLE') { super(code); } }

/** the check that happens before anything is read: a video file of a sane size (a pasted address is handled by the drop zone, never here) */
export function checkReferenceFile(file: { type: string; size: number; name?: string }): 'NOT_VIDEO' | 'TOO_BIG' | null {
  if (!/^video\//i.test(file.type) && !/\.(mp4|mov|webm|m4v|mkv)$/i.test(file.name ?? '')) return 'NOT_VIDEO';
  return file.size > REFERENCE_MAX_BYTES ? 'TOO_BIG' : null;
}

/** sample times: every 0.5 s (or sparser, at most 120 samples) */
export function referenceSampleTimes(durationSec: number): number[] {
  if (!(durationSec > 1)) return [];
  const count = Math.min(REFERENCE_MAX_SAMPLES, Math.max(2, Math.floor(durationSec / 0.5)));
  const step = (durationSec - 0.2) / count;
  return Array.from({ length: count }, (_, i) => +(0.1 + (i + 0.5) * step).toFixed(2));
}
/** the moments (midway between two samples) at which the picture changed by more than the cut threshold */
export function cutTimesFromDistances(times: number[], distances: number[], threshold = SCENE_CUT_THRESHOLD): number[] {
  return distances.flatMap((d, i) => d > threshold ? [+((times[i] + times[i + 1]) / 2).toFixed(2)] : []);
}
/** `n` evenly spaced times for the stills, away from the very first and last frame */
export const stillTimesFor = (durationSec: number, n = REFERENCE_STILLS) => Array.from({ length: n }, (_, i) => +Math.min(durationSec - 0.1, Math.max(0.1, (i + 0.5) * durationSec / n)).toFixed(2));

/** gives the page a turn: called between small units of work so that reading the example never freezes the tab */
export const yieldToPage = () => new Promise<void>(ok => setTimeout(ok, 0));

/** Share of 50 ms windows that are louder than the quiet floor (speech or any steady sound). Chunked: yields to the page every ~200 ms of audio work. No recogniser is run (it froze the tab); the words per minute stay unknown. */
export async function loudShare(samples: Float32Array, sampleRate: number, signal?: AbortSignal): Promise<number | null> {
  const win = Math.max(1, Math.round(sampleRate * 0.05));
  const count = Math.floor(samples.length / win);
  if (count < 10) return null;
  const rms = new Array<number>(count);
  for (let w = 0; w < count; w++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    let sum = 0; for (let i = w * win; i < (w + 1) * win; i++) sum += samples[i] * samples[i];
    rms[w] = Math.sqrt(sum / win);
    if (w % 400 === 399) await yieldToPage();
  }
  const peak = Math.max(...rms);
  if (peak < 0.01) return 0;
  const floor = Math.max(0.01, peak * 0.12);
  return +(rms.filter(v => v > floor).length / count).toFixed(2);
}
/** Browser only: the loud share of the first 30 s of the example's sound, or null when it cannot be decoded (big file, no audio, unsupported). */
export async function readReferenceSpeech(file: File, signal?: AbortSignal): Promise<number | null> {
  if (file.size > 60 * 1024 * 1024 || typeof AudioContext === 'undefined') return null;
  let context: AudioContext | null = null;
  try {
    context = new AudioContext();
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const head = decoded.getChannelData(0).subarray(0, Math.floor(decoded.sampleRate * 30));
    return await loudShare(head, decoded.sampleRate, signal);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return null;
  } finally { void context?.close().catch(() => undefined); }
}

const toBase64 = (blob: Blob) => new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => fail(r.error); r.readAsDataURL(blob); });

export type ReferenceFrames = { durationSec: number; shots: number[]; stills: string[] };
/** Browser only: reads the rhythm (dense small frames, histogram change -> shot lengths) and takes six stills. Throws ReferenceReadError. */
export async function readReferenceFrames(url: string, signal?: AbortSignal): Promise<ReferenceFrames> {
  const video = document.createElement('video');
  try {
    video.muted = true; video.preload = 'auto'; video.src = url;
    await new Promise<void>((ok, fail) => { video.onloadeddata = () => ok(); video.onerror = () => fail(new ReferenceReadError('UNREADABLE')); });
    const durationSec = video.duration;
    if (!Number.isFinite(durationSec) || durationSec < 1) throw new ReferenceReadError('UNREADABLE');
    if (durationSec > REFERENCE_MAX_SEC) throw new ReferenceReadError('TOO_LONG');
    const seek = (t: number) => new Promise<void>(ok => { video.onseeked = () => ok(); video.currentTime = t; });

    const small = document.createElement('canvas');
    small.width = SCENE_SAMPLE_WIDTH; small.height = Math.max(8, Math.round(SCENE_SAMPLE_WIDTH * video.videoHeight / Math.max(1, video.videoWidth)));
    const sctx = small.getContext('2d', { willReadFrequently: true });
    if (!sctx) throw new ReferenceReadError('UNREADABLE');
    const times = referenceSampleTimes(durationSec);
    const histograms: number[][] = [];
    for (const t of times) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await seek(t); sctx.drawImage(video, 0, 0, small.width, small.height);
      histograms.push(lumaHistogram(sctx.getImageData(0, 0, small.width, small.height).data));
      await yieldToPage();
    }
    const distances = histograms.slice(1).map((h, i) => histogramDistance(histograms[i], h));
    const shots = shotsFromCuts(cutTimesFromDistances(times, distances), durationSec);

    const big = document.createElement('canvas');
    big.width = REFERENCE_STILL_WIDTH; big.height = Math.round(REFERENCE_STILL_WIDTH * video.videoHeight / Math.max(1, video.videoWidth));
    const bctx = big.getContext('2d');
    if (!bctx) throw new ReferenceReadError('UNREADABLE');
    const stills: string[] = [];
    for (const t of stillTimesFor(durationSec)) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      await seek(t); bctx.drawImage(video, 0, 0, big.width, big.height);
      const blob = await new Promise<Blob | null>(ok => big.toBlob(ok, 'image/jpeg', 0.7));
      if (blob) stills.push(await toBase64(blob));
    }
    return { durationSec: +durationSec.toFixed(1), shots, stills };
  } catch (error) {
    if (error instanceof ReferenceReadError || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    throw new ReferenceReadError('UNREADABLE');
  } finally { video.removeAttribute('src'); video.load(); }
}

/** The numbers sent to the server: the rhythm measured here plus the loud share of the sound (null when it could not be read); words per minute is not measured. */
export function measuredFrom(frames: Pick<ReferenceFrames, 'durationSec' | 'shots'>, speechRatio: number | null): MeasuredReference {
  return { durationSec: frames.durationSec, shots: frames.shots, speechRatio, wpm: null };
}

/** The whole body of the one request the example causes: numbers, the permission flag and at most six small stills. No file, no audio, no name. */
export function referenceRequestBody(brandId: string, measured: MeasuredReference, stills: string[]) {
  return { brandId, rights: true as const, measured, stills: stills.slice(0, REFERENCE_STILLS) };
}
