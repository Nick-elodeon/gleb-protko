// Copied from Social Assist src/lib/montage/asr.ts (parity 07.12): same model fallback (small → base), same 16 kHz resampling of the file.
'use client';

import { prepareWhisperModel, releaseMemoryModelCache } from './asr-model-cache';

// 'large-v3-turbo' (07.12): the server's accurate model, run on this computer's GPU — Latvian needs it; small hears nonsense
export type AsrModel = 'base' | 'small' | 'large-v3-turbo';
export type AsrWord = { id: number; text: string; raw: string; start: number; end: number };
export type AsrProgress = { phase: 'download' | 'decode' | 'model-load' | 'transcribe'; progress: number };

class ModelPreparationError extends Error {
  constructor(cause: unknown) {
    super('Local speech model preparation failed', { cause });
    this.name = 'ModelPreparationError';
  }
}

export function asrErrorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === 'AbortError') return 'Распознавание отменено. Видео и проект не изменены.';
  if (error instanceof ModelPreparationError) {
    if (error.cause instanceof DOMException && error.cause.name === 'QuotaExceededError') {
      return 'В браузере не хватило места для модели распознавания. Освободите место или добавьте готовую расшифровку в разделе «Есть текст ролика?».';
    }
    if (error.cause instanceof Error && /Could not download|Failed to fetch|HTTP \d{3}|Load failed/i.test(error.cause.message)) return 'Не удалось подготовить модель распознавания. Проверьте подключение к интернету и повторите попытку. Видео и звук остаются в браузере.';
    return 'Не удалось загрузить или сохранить модель распознавания. Проверьте подключение и доступность хранилища сайта в браузере либо добавьте готовую расшифровку. Видео и звук остаются в браузере.';
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message === 'CLOUD_CAPTIONS_UNAVAILABLE') return 'Распознавание речи сейчас недоступно. Титры можно сделать позже или вставить текст ролика в разделе «Есть текст ролика?» — тогда титры появятся сразу.';
  if (message === 'CLOUD_CAPTIONS_FAILED') return 'Не получилось сделать титры: связь с сервером прервалась. Проверьте интернет и нажмите ещё раз.';
  if (message === 'WEBGPU_NO_F16') return 'Видеокарта этого компьютера не поддерживает точную модель распознавания (нужен WebGPU с fp16). Речь распознает сервер — это дольше.';
  if (message.startsWith('WEBGPU_REQUIRED:')) return 'Локальное распознавание недоступно в этом браузере. Откройте редактор в актуальном Chrome или Edge с поддержкой WebGPU либо добавьте готовую расшифровку в разделе «Есть текст ролика?».';
  if (/Could not download|Failed to fetch|HTTP \d{3}|model cache is required/i.test(message)) return 'Не удалось подготовить модель распознавания. Проверьте подключение к интернету и повторите попытку. Видео и звук остаются в браузере.';
  if (/decode|audio|demux|unsupported format/i.test(message)) return 'Не удалось прочитать звуковую дорожку этого видео. Проверьте файл или добавьте готовую расшифровку в разделе «Есть текст ролика?».';
  return 'Локальное распознавание не завершилось. Проверьте свободную память и поддержку WebGPU, затем повторите попытку. Файл видео остаётся в браузере.';
}

/** Panel name of SA's transcribeWords (same code): kept for the callers of the panel. `keepModel`: see transcribeWords. */
export const transcribeLocal = (file: File, language: string, model: AsrModel, onProgress: (p: AsrProgress) => void, signal?: AbortSignal, opts?: { keepModel?: boolean }) => transcribeWords(file, language, model, onProgress, signal, undefined, opts);

/**
 * large-v3-turbo runs its encoder in fp16 (the vendor's dtype): a GPU without `shader-f16` cannot load it. Checked BEFORE the 1.6 GB
 * download, so such a computer goes to the server at once instead of downloading the model and failing on load. Other models: fp32.
 */
export async function gpuSupports(model: AsrModel): Promise<boolean> {
  if (model !== 'large-v3-turbo') return true;
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter: () => Promise<{ features: { has: (f: string) => boolean } } | null> } }).gpu;
    const adapter = await gpu?.requestAdapter();
    return Boolean(adapter?.features.has('shader-f16'));
  } catch { return false; }
}

/** Frees a model kept loaded between files (`keepModel`), and the in-memory copy of its files when the browser would not store them. */
export async function releaseAsrModel(model?: AsrModel) {
  const whisper = await import('@remotion/whisper-webgpu');
  await whisper.disposeWhisperModel(model ? { model } : {}).catch(() => undefined);
  releaseMemoryModelCache();
}

/**
 * Word-timed speech recognition in the visitor's browser (WebGPU Whisper).
 * Audio is decoded and processed locally; only public model files are downloaded.
 */
export async function transcribeWords(file: File, language: string, model: AsrModel, onProgress: (p: AsrProgress) => void, signal?: AbortSignal, onWaveform?: (mono16k: Float32Array) => void,
  /** keepModel: several files in a row («Ролик из материалов», 7 clips) — the model stays loaded on the GPU between them (loading
   *  large-v3-turbo again per clip cost tens of seconds each, and a model kept only in memory was downloaded again, 1.6 GB per clip);
   *  the caller frees it with releaseAsrModel(). */
  opts?: { keepModel?: boolean }): Promise<AsrWord[]> {
  const whisper = await import('@remotion/whisper-webgpu');
  let ok = false;
  try {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const gpu = await whisper.canUseWhisperWebGpu();
    if (!gpu.supported) throw new Error(`WEBGPU_REQUIRED: ${gpu.reason}`);
    if (!(await gpuSupports(model))) throw new Error('WEBGPU_NO_F16');
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    // Audio first: the caller can send it for accurate text while the on-device model is prepared and runs (both in parallel).
    onProgress({ phase: 'decode', progress: 0 });
    const waveform = await whisper.resampleTo16Khz({ file });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    onWaveform?.(waveform);
    const prepare = (m: AsrModel) => prepareWhisperModel(onProgress => whisper.downloadWhisperModel({ model: m, signal, onProgress }), m,
      progress => onProgress({ phase: 'download', progress }), signal);
    try {
      await prepare(model);
    } catch (error) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      // 2026-12-03 prod: the large «accurate» model (~350 MB encoder) can fail to download/cache in some browsers while the
      // fast one works. Rather than stop the person, fall back once to the fast model; only if that fails too is it an error.
      if (model !== 'small') throw new ModelPreparationError(error);
      try { await prepare('base'); model = 'base'; } catch (fallbackError) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        throw new ModelPreparationError(fallbackError);
      }
    }
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    onProgress({ phase: 'transcribe', progress: 0 });
    const out = await whisper.transcribe({
      channelWaveform: waveform, model, language, chunkLengthInSeconds: 15, strideLengthInSeconds: 3, signal,
      onModelLoadProgress: v => onProgress({ phase: 'model-load', progress: v.progress ?? 0 }),
    });
    ok = true;
    return out.words.map((w, i) => ({ id: i, text: w.text.trim(), raw: w.text.trim(), start: w.startInSeconds, end: Math.max(w.endInSeconds, w.startInSeconds + 0.05) })).filter(w => w.text);
  } finally {
    // a failed run always frees the GPU; a kept model stays for the caller's next file
    if (!opts?.keepModel || !ok) {
      await whisper.disposeWhisperModel({ model }).catch(() => undefined);
      releaseMemoryModelCache(); // a model that was only kept in memory (browser storage refused it) is freed with the run
    }
  }
}
