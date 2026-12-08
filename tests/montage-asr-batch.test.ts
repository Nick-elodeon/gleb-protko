/**
 * Browser speech recognition for several clips («Ролик из материалов», 7 clips): the vendor (@remotion/whisper-webgpu) is mocked.
 * Root causes pinned (07.12): the accurate model was loaded onto the GPU again for every clip (disposed after each), and a computer
 * whose GPU has no fp16 downloaded 1.6 GB before failing.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const whisper = vi.hoisted(() => ({
  canUseWhisperWebGpu: vi.fn(), downloadWhisperModel: vi.fn(), resampleTo16Khz: vi.fn(), transcribe: vi.fn(), disposeWhisperModel: vi.fn(),
}));
vi.mock("@remotion/whisper-webgpu", () => whisper);
vi.mock("@huggingface/transformers", () => ({ env: { useBrowserCache: true, cacheKey: "transformers-cache" } }));

import { activeAsrRuns, asrErrorMessage, gpuSupports, IDLE_MS, loadedAsrModel, modelLoadEvent, releaseAsrModel, transcribeWords } from "@/lib/video-editor/client/asr";

const gpu = (f16: boolean) => vi.stubGlobal("navigator", { gpu: { requestAdapter: async () => ({ features: new Set(f16 ? ["shader-f16"] : []) }) } });
const file = new File(["RIFF"], "speech.wav", { type: "audio/wav" });

beforeEach(() => {
  vi.resetAllMocks();
  whisper.canUseWhisperWebGpu.mockResolvedValue({ supported: true });
  whisper.downloadWhisperModel.mockResolvedValue({ alreadyDownloaded: true });
  // 08.12: the recogniser decodes only speech stretches (VAD): 2 s of speech-like sound, quiet edges
  whisper.resampleTo16Khz.mockResolvedValue(Float32Array.from({ length: 32_000 }, (_, i) => (i > 3_000 && i < 29_000 ? Math.sin(i * 0.3) * 0.4 * ((i * 7919) % 13 / 13) : 0)));
  whisper.transcribe.mockResolvedValue({ words: [{ text: " Robert,", startInSeconds: 0.2, endInSeconds: 0.6 }, { text: " ko", startInSeconds: 0.7, endInSeconds: 0.8 }] });
  whisper.disposeWhisperModel.mockResolvedValue(undefined);
});
afterEach(async () => { vi.unstubAllGlobals(); vi.useRealTimers(); await releaseAsrModel(); });

it("seven clips in a row: the model is prepared per clip (a cache check) but never disposed until the caller releases it", async () => {
  gpu(true);
  for (let i = 0; i < 7; i++) {
    const words = await transcribeWords(file, "lv", "large-v3-turbo", () => undefined, undefined, undefined, { keepModel: true });
    expect(words.map((w) => w.text)).toEqual(["Robert,", "ko"]);
  }
  expect(whisper.disposeWhisperModel).not.toHaveBeenCalled();
  expect(whisper.transcribe).toHaveBeenCalledTimes(7);
  expect(whisper.transcribe.mock.calls[0][0]).toMatchObject({ model: "large-v3-turbo", language: "lv", chunkLengthInSeconds: 30, strideLengthInSeconds: 5 });
  await releaseAsrModel();
  expect(whisper.disposeWhisperModel).toHaveBeenCalledTimes(1);
});

it("09.12 the editor, video after video: one load per session — the model stays on the GPU between editor runs", async () => {
  gpu(true);
  for (let i = 0; i < 6; i++) await transcribeWords(file, "lv", "large-v3-turbo", () => undefined);
  expect(whisper.disposeWhisperModel).not.toHaveBeenCalled();
  expect(loadedAsrModel()).toBe("large-v3-turbo");
});

it("09.12 the kept model is freed after the idle time, and when another model is needed", async () => {
  gpu(true);
  vi.useFakeTimers();
  await transcribeWords(file, "ru", "small", () => undefined);
  await transcribeWords(file, "lv", "large-v3-turbo", () => undefined);
  expect(whisper.disposeWhisperModel).toHaveBeenCalledWith({ model: "small" });
  expect(loadedAsrModel()).toBe("large-v3-turbo");
  whisper.disposeWhisperModel.mockClear();
  await vi.advanceTimersByTimeAsync(IDLE_MS + 10);
  expect(whisper.disposeWhisperModel).toHaveBeenCalledTimes(1);
  expect(loadedAsrModel()).toBe(null);
});

it("09.12 runs are serialised and counted: two at once never load two models together; a release asked mid-run waits for the end", async () => {
  gpu(true);
  let inside = 0, maxInside = 0;
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  whisper.transcribe.mockImplementation(async () => { inside++; maxInside = Math.max(maxInside, inside); await hold; inside--; return { words: [{ text: " ko", startInSeconds: 0.7, endInSeconds: 0.8 }] }; });
  const a = transcribeWords(file, "ru", "small", () => undefined);
  const b = transcribeWords(file, "lv", "large-v3-turbo", () => undefined);
  await new Promise((r) => setTimeout(r, 20));
  expect(activeAsrRuns()).toBe(2);
  await releaseAsrModel(); // the export asks the GPU back while a recognition runs
  expect(whisper.disposeWhisperModel).not.toHaveBeenCalled();
  release();
  await Promise.all([a, b]);
  expect(maxInside).toBe(1);
  // small was freed before large-v3-turbo was used, and the release asked mid-run happened after the last run
  expect(whisper.disposeWhisperModel.mock.calls.map((c) => c[0])).toEqual([{ model: "small" }, {}]);
  expect(loadedAsrModel()).toBe(null);
  expect(activeAsrRuns()).toBe(0);
});

it("09.12 the idle timer never frees a model a new run has started on", async () => {
  gpu(true);
  vi.useFakeTimers();
  await transcribeWords(file, "lv", "large-v3-turbo", () => undefined);
  let release!: () => void;
  whisper.transcribe.mockImplementation(async () => { await new Promise<void>((r) => { release = r; }); return { words: [{ text: " ko", startInSeconds: 0.7, endInSeconds: 0.8 }] }; });
  const run = transcribeWords(file, "lv", "large-v3-turbo", () => undefined);
  await vi.advanceTimersByTimeAsync(IDLE_MS + 10);
  expect(whisper.disposeWhisperModel).not.toHaveBeenCalled();
  release();
  await run;
  expect(loadedAsrModel()).toBe("large-v3-turbo");
});

it("keepModel:false frees the model right after the file", async () => {
  gpu(true);
  await transcribeWords(file, "lv", "large-v3-turbo", () => undefined, undefined, undefined, { keepModel: false });
  expect(whisper.disposeWhisperModel).toHaveBeenCalledWith({ model: "large-v3-turbo" });
});

it("09.12 a pipeline loaded earlier replays «ready»: the label says recognition, not «загружаю модель»", async () => {
  expect(modelLoadEvent({ status: "ready", progress: 1 }, 0.5)).toEqual({ phase: "transcribe", progress: 0.5 });
  expect(modelLoadEvent({ status: "initializing", progress: null }, 0)).toEqual({ phase: "model-load", progress: 0 });
  gpu(true);
  whisper.transcribe.mockImplementation(async (o: { onModelLoadProgress?: (v: unknown) => void }) => { o.onModelLoadProgress?.({ status: "ready", progress: 1 }); return { words: [{ text: " ko", startInSeconds: 0.7, endInSeconds: 0.8 }] }; });
  const phases: string[] = [];
  await transcribeWords(file, "lv", "large-v3-turbo", (p) => phases.push(p.phase));
  expect(phases).not.toContain("model-load");
});

it("a failed clip frees the GPU even when the model was to be kept", async () => {
  gpu(true);
  whisper.transcribe.mockRejectedValueOnce(new Error("GPU device lost"));
  await expect(transcribeWords(file, "lv", "large-v3-turbo", () => undefined, undefined, undefined, { keepModel: true })).rejects.toThrow("GPU device lost");
  expect(whisper.disposeWhisperModel).toHaveBeenCalledTimes(1);
});

it("no fp16 on the GPU: refused before any download, with words a person understands", async () => {
  gpu(false);
  expect(await gpuSupports("large-v3-turbo")).toBe(false);
  expect(await gpuSupports("small")).toBe(true);
  const e = await transcribeWords(file, "lv", "large-v3-turbo", () => undefined).catch((x) => x);
  expect(String(e)).toContain("WEBGPU_NO_F16");
  expect(whisper.downloadWhisperModel).not.toHaveBeenCalled();
  expect(asrErrorMessage(e)).toMatch(/сервер/u);
});
