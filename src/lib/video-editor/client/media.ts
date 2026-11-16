"use client";
/** Browser-only media helpers: duration probe, audio decoding and analysis. Nothing here uploads anything. */
import { QuietWindowDetector, type QuietInterval, type QuietWindow } from "@/lib/montage/quiet-window-detector";
import { ANALYSIS_RATE, encodeWav, mixToMono, resampleLinear, rmsWindows, speechSpans, type Span } from "../audio";

export type VideoMeta = { duration: number; width: number; height: number };

/** Reads duration and size from the file's metadata. Rejects (readable text) for files the browser cannot play. */
export function probeVideoFile(file: File, signal?: AbortSignal): Promise<VideoMeta> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.preload = "metadata"; v.muted = true; v.playsInline = true;
    const done = () => { v.removeAttribute("src"); v.load(); URL.revokeObjectURL(url); signal?.removeEventListener("abort", onAbort); };
    const onAbort = () => { done(); reject(new DOMException("Aborted", "AbortError")); };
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
