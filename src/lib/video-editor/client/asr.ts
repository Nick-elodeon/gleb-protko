"use client";
/**
 * Word-timed speech recognition in the browser (WebGPU Whisper), as in Social Assist: the sound never leaves the
 * device, only the public model files are downloaded (cached by the browser after the first run). No Gemini, no money.
 */
import { prepareWhisperModel } from "./asr-model-cache";
import { mixToMono, resampleLinear } from "../audio";
import type { DecodedAudio } from "./media";

export type AsrModel = "base" | "small";
export type AsrProgress = { phase: "download" | "decode" | "model-load" | "transcribe"; progress: number };
export type AsrWord = { id: number; text: string; raw: string; start: number; end: number };

class ModelPreparationError extends Error {
  constructor(cause: unknown) { super("Local speech model preparation failed", { cause }); this.name = "ModelPreparationError"; }
}

export function asrErrorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "Распознавание отменено. Ролик не изменён.";
  if (error instanceof ModelPreparationError) {
    if (error.cause instanceof DOMException && error.cause.name === "QuotaExceededError") return "В браузере не хватило места для модели распознавания. Освободите место или вставьте текст ролика вручную.";
    return "Не удалось загрузить модель распознавания. Проверьте интернет и повторите.";
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.startsWith("WEBGPU_REQUIRED:")) return "Распознавание в этом браузере недоступно. Откройте редактор в свежем Chrome или Edge (нужен WebGPU) или вставьте текст вручную.";
  if (/Could not download|Failed to fetch|HTTP \d{3}|model cache is required/i.test(message)) return "Не удалось подготовить модель распознавания. Проверьте интернет и повторите.";
  return "Распознавание не завершилось. Закройте лишние вкладки и повторите.";
}

/** Whisper in the browser: the decoded track → words with times (seconds of the source). */
export async function transcribeLocal(a: DecodedAudio, language: string, model: AsrModel, onProgress: (p: AsrProgress) => void, signal?: AbortSignal): Promise<AsrWord[]> {
  const whisper = await import("@remotion/whisper-webgpu");
  try {
    signal?.throwIfAborted();
    const gpu = await whisper.canUseWhisperWebGpu();
    if (!gpu.supported) throw new Error(`WEBGPU_REQUIRED: ${gpu.reason}`);
    try {
      await prepareWhisperModel((cb) => whisper.downloadWhisperModel({ model, signal, onProgress: cb }), model, (progress) => onProgress({ phase: "download", progress }), signal);
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new ModelPreparationError(error);
    }
    onProgress({ phase: "decode", progress: 0 });
    const waveform = resampleLinear(mixToMono(a.channels), a.rate, 16_000);
    signal?.throwIfAborted();
    onProgress({ phase: "transcribe", progress: 0 });
    const out = await whisper.transcribe({
      channelWaveform: waveform, model, language, chunkLengthInSeconds: 15, strideLengthInSeconds: 3, signal,
      onModelLoadProgress: (v) => onProgress({ phase: "model-load", progress: (v as { progress?: number }).progress ?? 0 }),
    });
    return out.words
      .map((w, i) => ({ id: i, text: w.text.trim(), raw: w.text.trim(), start: w.startInSeconds, end: Math.max(w.endInSeconds, w.startInSeconds + 0.05) }))
      .filter((w) => w.text);
  } finally {
    await whisper.disposeWhisperModel({ model }).catch(() => undefined);
  }
}
