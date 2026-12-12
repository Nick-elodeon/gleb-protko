"use client";
/** Browser-only media helpers: duration probe, audio decoding and analysis. Nothing here uploads anything. */
import { QuietWindowDetector, type QuietInterval, type QuietWindow } from "@/lib/montage/quiet-window-detector";
import { ANALYSIS_RATE, encodeWav, mixToMono, onVideoTimeline, resampleLinear, rmsWindows, speechSpans, type Span } from "../audio";

export type VideoMeta = { duration: number; width: number; height: number };

/** Reads duration and size from the file's metadata. Rejects (readable text) for files the browser cannot play. */
export function probeVideoFile(file: File, signal?: AbortSignal): Promise<VideoMeta> {
  const url = URL.createObjectURL(file);
  return probeVideoUrl(url, signal).finally(() => URL.revokeObjectURL(url));
}

/**
 * Duration and frame size of a video at `url` — a blob URL or the server copy of a project (`/api/pool/<id>/original`, owner 12.12: the
 * editor streams it at once instead of waiting for the whole file). Only the metadata is read (a few range requests).
 */
export function probeVideoUrl(url: string, signal?: AbortSignal): Promise<VideoMeta> {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.preload = "metadata"; v.muted = true; v.playsInline = true;
    const done = () => { v.removeAttribute("src"); v.load(); signal?.removeEventListener("abort", onAbort); };
    const onAbort = () => { done(); reject(new DOMException("Aborted", "AbortError")); };
    if (signal?.aborted) { reject(new DOMException("Aborted", "AbortError")); return; }
    signal?.addEventListener("abort", onAbort, { once: true });
    v.onloadedmetadata = () => {
      const m = { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
      done();
      if (!Number.isFinite(m.duration) || m.duration <= 0 || !m.width || !m.height) reject(new Error("В файле нет видео, которое умеет показывать браузер."));
      else resolve(m);
    };
    v.onerror = () => { done(); reject(new Error("Браузер не смог открыть этот файл. Попробуйте MP4 (H.264) или WebM.")); };
    v.src = url;
  });
}

export type DecodedAudio = { channels: Float32Array[]; rate: number; seconds: number };

/**
 * Where the audio track starts on the video's timeline (s, ≥ 0; 0 when unknown or for a plain audio file). decodeAudioData drops it
 * (08.12, Chromium measured: an MP4 whose audio starts at 0.478 s decoded with every sound 0.478 s early). A negative first timestamp
 * is the AAC priming the decoder already trims. Measured from the container's start (the earlier of the tracks, as ffmpeg's start_time):
 * a video track starting later than 0 moves t = 0 with it.
 */
export async function audioStartOf(file: Blob): Promise<number> {
  try {
    const mb = await import("mediabunny");
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    try {
      const a = await input.getPrimaryAudioTrack();
      const t = a ? await a.getFirstTimestamp() : 0;
      const v = await input.getPrimaryVideoTrack().then((x) => (x ? x.getFirstTimestamp() : 0)).catch(() => 0);
      const off = t - (Number.isFinite(v) && v > 0 ? Math.min(v, t) : 0);
      return Number.isFinite(off) && off > 0 ? off : 0;
    } finally { input.dispose?.(); }
  } catch { return 0; }
}

/** The 16 kHz mono sound of a video on the video's own timeline: what every speech path (device Whisper, our server, the VAD) hears. */
export async function speechWave(file: File): Promise<Float32Array> {
  const [wave, start] = await Promise.all([(await import("@remotion/whisper-webgpu")).resampleTo16Khz({ file }), audioStartOf(file)]);
  return onVideoTimeline(wave, 16_000, start);
}

/** decodeAudio on the video's timeline (the analysis, the cuts and the exported voice line up with the frames). */
export async function decodeVideoAudio(file: File): Promise<DecodedAudio | null> {
  const [a, start] = await Promise.all([decodeAudio(file), audioStartOf(file)]);
  if (!a || start <= 0) return a;
  const channels = a.channels.map((ch) => onVideoTimeline(ch, a.rate, start));
  return { ...a, channels, seconds: channels[0].length / a.rate };
}

/** Whole-file decode (≤ 60 s of audio after the limits): null when the file has no audio track the browser can decode. */
export async function decodeAudio(file: File): Promise<DecodedAudio | null> {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  const ctx = new Ctx();
  try {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    return { channels: Array.from({ length: Math.min(2, buf.numberOfChannels) }, (_, i) => buf.getChannelData(i).slice()), rate: buf.sampleRate, seconds: buf.duration };
  } catch { return null; }
  finally { void ctx.close().catch(() => undefined); }
}

export type AudioAnalysis = { windows: QuietWindow[]; quiet: QuietInterval[]; spans: Span[] };

/** RMS windows, quiet intervals and voiced spans: numbers only, the samples are dropped right after. */
export function analyzeAudio(a: DecodedAudio): AudioAnalysis {
  const mono = resampleLinear(mixToMono(a.channels), a.rate, ANALYSIS_RATE);
  const windows = rmsWindows(mono, ANALYSIS_RATE);
  const det = new QuietWindowDetector({ keepWindows: false });
  for (const w of windows) det.push(w);
  return { windows, quiet: det.finish().intervals, spans: speechSpans(windows) };
}

/** 16 kHz mono WAV of the whole track — what the person agreed to send for transcription. */
export function wavForTranscription(a: DecodedAudio): Blob {
  const mono = resampleLinear(mixToMono(a.channels), a.rate, ANALYSIS_RATE);
  return new Blob([encodeWav(mono, ANALYSIS_RATE) as BlobPart], { type: "audio/wav" });
}
