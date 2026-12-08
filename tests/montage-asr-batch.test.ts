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

import { asrErrorMessage, gpuSupports, releaseAsrModel, transcribeWords } from "@/lib/video-editor/client/asr";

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
afterEach(() => vi.unstubAllGlobals());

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

it("one file (the editor): disposed right after, as in Social Assist", async () => {
  gpu(true);
  await transcribeWords(file, "lv", "large-v3-turbo", () => undefined);
  expect(whisper.disposeWhisperModel).toHaveBeenCalledWith({ model: "large-v3-turbo" });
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
