// Copied from Social Assist src/lib/montage/asr.ts (parity 07.12): same model fallback (small → base), same 16 kHz resampling of the file.
'use client';

import { memoryModelCacheActive, prepareWhisperModel, releaseMemoryModelCache } from './asr-model-cache';
import { speechRegions } from '@/lib/montage/vad-timings';
import { onVideoTimeline } from '../audio';
import { audioStartOf } from './media';
import { guardWords, transcriptionWindows, type GWord } from '@/lib/montage/asr-guard';

/** Decoding of one window: greedy first; the fallbacks sample (Whisper's temperature fallback) and forbid a repeated 3-gram. */
export type DecodeOpts = { doSample?: boolean; temperature?: number; noRepeatNgramSize?: number; repetitionPenalty?: number };
/** Whisper's production temperature fallback (0 → 0.2 … 1.0), cut to three tries: a result that fails the loop guard is decoded again. */
export const FALLBACKS: DecodeOpts[] = [
  {},
  { doSample: true, temperature: 0.4, noRepeatNgramSize: 3, repetitionPenalty: 1.1 },
  { doSample: true, temperature: 0.8, noRepeatNgramSize: 3, repetitionPenalty: 1.15 },
];

/**
 * 08.12 (an 18 s Latvian clip → «ka varu,» ×100): the whole file went through Whisper in 15 s windows with 3 s strides — the tail window
 * was mostly padding, and greedy decoding looped. Now, like a production Whisper setup:
 *  - a VAD (lib/montage/vad-timings.ts) finds the speech; only those stretches are recognised (silence never reaches the model);
 *  - each stretch (≤ 28 s, one window) is decoded alone — no text of the previous window conditions the next;
 *  - a window whose words fail the loop guard (repeats, stacked times, compression ratio > 2.4) is decoded again with the temperature
 *    fallback; the best try is kept, and what is still a loop is dropped by the guard;
 *  - word times are clamped inside their window and the media.
 * Pure apart from the injected `decode` (tests drive it).
 */
export async function transcribeBySpeech(waveform: Float32Array, decode: (window: Float32Array, opts: DecodeOpts) => Promise<GWord[]>, onProgress: (p: number) => void, signal?: AbortSignal, rate = 16_000, log?: (line: string) => void): Promise<GWord[]> {
  const duration = waveform.length / rate;
  // conservative VAD (08.12 retest): anything that might be speech goes to the model; only clear silence is skipped, and the log says how much
  const windows = transcriptionWindows(speechRegions(waveform, rate, 0, duration, { loose: true }), duration);
  const given = windows.reduce((a, w) => a + w.end - w.start, 0);
  log?.(`device VAD: ${windows.length} window(s) ${windows.map((w) => `${w.start.toFixed(1)}–${w.end.toFixed(1)}`).join(", ")} · skipped ${(duration - given).toFixed(1)} s of ${duration.toFixed(1)} s`);
  const out: GWord[] = [];
  for (const [k, w] of windows.entries()) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const slice = waveform.subarray(Math.floor(w.start * rate), Math.ceil(w.end * rate));
    let best: { words: GWord[]; dropped: number; significant: boolean } | null = null;
    for (const opts of FALLBACKS) {
      const heard = (await decode(slice, opts)).filter(x => x.text)
        .map(x => ({ text: x.text, start: Math.min(w.end, w.start + Math.max(0, x.start)), end: Math.min(w.end, w.start + Math.max(0, x.end, x.start)) }));
      const g = guardWords(heard, { duration: w.end });
      log?.(`device window ${w.start.toFixed(1)}–${w.end.toFixed(1)} try ${FALLBACKS.indexOf(opts) + 1}: ${heard.length} words, guard dropped ${g.dropped}, ratio ${g.compression.toFixed(2)}${g.significant ? " (rejected)" : ""}`);
      // words before the window's own start (a clamp artefact) are out too
      const words = g.words.filter(x => x.start >= w.start - 0.01);
      if (!best || g.dropped < best.dropped || (best.significant && !g.significant)) best = { words, dropped: g.dropped, significant: g.significant };
      if (!g.significant && g.dropped === 0) break;
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    }
    out.push(...(best?.words ?? []));
    onProgress((k + 1) / windows.length);
  }
  return out.sort((a, b) => a.start - b.start);
}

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

/** The vendor's model-load event as our progress: `ready` (loaded now, or replayed by a pipeline loaded earlier) = recognition is on. Pure. */
export function modelLoadEvent(v: { status?: string | null; progress?: number | null }, transcribed: number): AsrProgress {
  if (v.status === 'ready') return { phase: 'transcribe', progress: transcribed };
  return { phase: 'model-load', progress: v.progress ?? 0 };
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

// ---- One model per browser session (09.12: six short Polar clips took 8+ min, «загружаю модель в видеокарту» before every clip)
// Root cause: every editor run disposed the pipeline in `finally`, so the next video loaded the model onto the GPU again (tens of seconds
// for large-v3-turbo; a model kept only in memory was even downloaded again). Now the loaded model stays for the session and is reused
// by every editor page and every clip; it is freed after IDLE_MS without a recognition, on a failure, or when another model is needed.
export const IDLE_MS = 10 * 60 * 1000;
let sessionModel: AsrModel | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
/** The model this session keeps loaded on the GPU (null: none). For tests and the progress label. */
export const loadedAsrModel = () => sessionModel;

// Runs are serialised (one promise chain) and counted: two runs never load two models at once, nothing is disposed while a run is on
// the GPU (a release asked meanwhile waits for the last run), and the idle timer never frees a model a new run has just started on.
let active = 0;
let chain: Promise<unknown> = Promise.resolve();
let releaseWanted = false;
/** Recognitions running or waiting their turn (tests, and the export that frees the GPU first). */
export const activeAsrRuns = () => active;
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

/**
 * Frees the model kept loaded for the session, and the in-memory copy of its files when the browser would not store them. While a
 * recognition runs, the release waits for the last one (never pulls the model from under it). The export calls it before rendering.
 */
export async function releaseAsrModel(model?: AsrModel) {
  clearIdle();
  if (active > 0) { releaseWanted = true; return; }
  // nothing loaded in this session: the vendor module is not even imported
  if (!model && !sessionModel && !memoryModelCacheActive()) return;
  if (!model || model === sessionModel) sessionModel = null;
  const whisper = await import('@remotion/whisper-webgpu');
  await whisper.disposeWhisperModel(model ? { model } : {}).catch(() => undefined);
  releaseMemoryModelCache();
}

/**
 * Word-timed speech recognition in the visitor's browser (WebGPU Whisper).
 * Audio is decoded and processed locally; only public model files are downloaded.
 */
export async function transcribeWords(file: File, language: string, model: AsrModel, onProgress: (p: AsrProgress) => void, signal?: AbortSignal, onWaveform?: (mono16k: Float32Array) => void,
  /** keepModel (default true since 09.12): the model stays loaded for the session (see IDLE_MS); `false` frees it right after this file. */
  opts?: { keepModel?: boolean; log?: (line: string) => void }): Promise<AsrWord[]> {
  active++;
  clearIdle();
  try {
    return await exclusive(() => transcribeOnce(file, language, model, onProgress, signal, onWaveform, opts));
  } finally {
    active--;
    if (active === 0) {
      if (releaseWanted) { releaseWanted = false; await releaseAsrModel(); }
      else if (sessionModel) idleTimer = setTimeout(() => { if (active === 0) void releaseAsrModel(); }, IDLE_MS);
    }
  }
}

async function transcribeOnce(file: File, language: string, model: AsrModel, onProgress: (p: AsrProgress) => void, signal: AbortSignal | undefined, onWaveform: ((mono16k: Float32Array) => void) | undefined,
  opts: { keepModel?: boolean; log?: (line: string) => void } | undefined): Promise<AsrWord[]> {
  const whisper = await import('@remotion/whisper-webgpu');
  const keep = opts?.keepModel !== false;
  let ok = false;
  try {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const gpu = await whisper.canUseWhisperWebGpu();
    if (!gpu.supported) throw new Error(`WEBGPU_REQUIRED: ${gpu.reason}`);
    if (!(await gpuSupports(model))) throw new Error('WEBGPU_NO_F16');
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    // Audio first: the caller can send it for accurate text while the on-device model is prepared and runs (both in parallel).
    onProgress({ phase: 'decode', progress: 0 });
    // on the video's timeline: a late-starting audio track would put every word that much early (client/media.ts speechWave)
    const waveform = onVideoTimeline(await whisper.resampleTo16Khz({ file }), 16_000, await audioStartOf(file));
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
    // another model is kept from an earlier file: freed first (two Whisper models on one GPU run out of memory)
    if (sessionModel && sessionModel !== model) { await whisper.disposeWhisperModel({ model: sessionModel }).catch(() => undefined); sessionModel = null; }
    onProgress({ phase: 'transcribe', progress: 0 });
    let done = 0;
    const words = await transcribeBySpeech(waveform, (win, opts) => whisper.transcribe({
      channelWaveform: win, model, language, chunkLengthInSeconds: 30, strideLengthInSeconds: 5, signal, ...opts,
      // an already loaded pipeline replays its last «ready» event: that is not a load, the label stays «Распознаю…» (09.12)
      onModelLoadProgress: v => onProgress(modelLoadEvent(v, done)),
    }).then(o => o.words.map(w => ({ text: w.text.trim(), start: w.startInSeconds, end: w.endInSeconds }))), p => { done = p; onProgress({ phase: 'transcribe', progress: p }); }, signal, 16_000, opts?.log);
    ok = true;
    if (keep) sessionModel = model;
    return words.map((w, i) => ({ id: i, text: w.text, raw: w.text, start: w.start, end: Math.max(w.end, w.start + 0.05) }));
  } finally {
    // a failed run always frees the GPU; a kept model stays for the next file of this session
    if (!keep || !ok) {
      if (sessionModel === model) sessionModel = null;
      await whisper.disposeWhisperModel({ model }).catch(() => undefined);
      releaseMemoryModelCache(); // a model that was only kept in memory (browser storage refused it) is freed with the run
    }
  }
}
