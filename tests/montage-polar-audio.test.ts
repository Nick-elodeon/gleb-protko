/**
 * Owner's rule (07.12, flag only): a Polar client's VOICE reaches a cloud speech model only with MONTAGE_CLOUD_ASR_POLAR=1.
 * One test per path that sends audio to a cloud transcriber: the editor's transcribe route (ai.ts), the bot montage (auto.ts),
 * the CAP1 route (source check), «Ролик из материалов» (source check), remix (source check).
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  transcribeAudio: vi.fn(), aiReady: vi.fn(), getProject: vi.fn(), getAsset: vi.fn(), assetBuffer: vi.fn(), aiGateForAsset: vi.fn(), analyseVideo: vi.fn(),
}));
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), transcribeAudio: m.transcribeAudio, aiReady: m.aiReady }));
vi.mock("@/lib/video-editor/service", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/service")>()), getProject: m.getProject }));
vi.mock("@/lib/assets", async (orig) => ({ ...(await orig<typeof import("@/lib/assets")>()), getAsset: m.getAsset, assetBuffer: m.assetBuffer }));
vi.mock("@/lib/pool/gate", async (orig) => ({ ...(await orig<typeof import("@/lib/pool/gate")>()), aiGateForAsset: m.aiGateForAsset }));
vi.mock("@/lib/video-editor/auto-media", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/auto-media")>()), analyseVideo: m.analyseVideo }));

import { transcribeProject } from "@/lib/video-editor/ai";
import { buildMontage } from "@/lib/video-editor/auto";

const session = { userId: "u1", role: "owner", businesses: ["polar", "homestory"] } as never;
const input = { audio: Buffer.alloc(2000), mime: "audio/wav", seconds: 10, language: "lv" as const, consent: true };

beforeEach(() => {
  vi.resetAllMocks();
  m.transcribeAudio.mockResolvedValue({ text: "Sveiki", aiRunId: "r1", costCents: 0 });
  delete process.env.MONTAGE_CLOUD_ASR_POLAR;
});
afterEach(() => { delete process.env.MONTAGE_CLOUD_ASR_POLAR; });

describe("editor «Расшифровать» route (video-editor/ai.ts transcribeProject)", () => {
  it("Polar with the browser's consent=1: no cloud call, the person is told to recognise on the computer", async () => {
    m.getProject.mockResolvedValue({ id: "p1", business: "polar" });
    const r = await transcribeProject(session, "p1", input);
    expect(m.transcribeAudio).not.toHaveBeenCalled();
    expect(r).toMatchObject({ mode: "manual", reason: "forced" });
    expect((r as { text: string }).text).toMatch(/Распознать/u);
  });
  it("Polar with the owner's switch, and HomeStory: the cloud is used", async () => {
    m.getProject.mockResolvedValue({ id: "p1", business: "polar" });
    process.env.MONTAGE_CLOUD_ASR_POLAR = "1";
    expect(await transcribeProject(session, "p1", input)).toMatchObject({ mode: "ai" });
    delete process.env.MONTAGE_CLOUD_ASR_POLAR;
    m.getProject.mockResolvedValue({ id: "p2", business: "homestory" });
    expect(await transcribeProject(session, "p2", input)).toMatchObject({ mode: "ai" });
    expect(m.transcribeAudio).toHaveBeenCalledTimes(2);
  });
});

describe("bot montage (video-editor/auto.ts buildMontage)", () => {
  const row = (business: string) => ({ id: "a1", business, payload: { kind: "video_from_pool", assetId: "x1", collectionId: "c1", origin: "bot", state: "new" } }) as never;
  const stop = new Error("stop-after-analyse");
  beforeEach(() => {
    m.getAsset.mockResolvedValue({ id: "x1", bytes: 1000, deletedAt: null });
    m.assetBuffer.mockResolvedValue(Buffer.alloc(10));
    m.aiGateForAsset.mockResolvedValue({ ok: true });
    m.aiReady.mockResolvedValue(true);
    m.analyseVideo.mockRejectedValue(stop);
  });
  it("Polar: the sound is not even extracted for the cloud (audio: false)", async () => {
    await expect(buildMontage(row("polar"))).rejects.toBe(stop);
    expect(m.analyseVideo.mock.calls[0][1]).toMatchObject({ audio: false });
  });
  it("Polar with the switch, and HomeStory: audio goes on", async () => {
    process.env.MONTAGE_CLOUD_ASR_POLAR = "1";
    await expect(buildMontage(row("polar"))).rejects.toBe(stop);
    delete process.env.MONTAGE_CLOUD_ASR_POLAR;
    await expect(buildMontage(row("homestory"))).rejects.toBe(stop);
    expect(m.analyseVideo.mock.calls.map((c) => c[1].audio)).toEqual([true, true]);
  });
});

describe("the other audio paths use the same switch (source)", () => {
  it("CAP1 route, remix, «Ролик из материалов»", () => {
    expect(readFileSync("src/app/api/video/projects/[id]/transcript/route.ts", "utf8")).toContain("cloudAudioAllowedFor(project.business)");
    expect(readFileSync("src/lib/remix/run.ts", "utf8")).toContain("cloudAudioAllowedFor(run.business)");
    const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    // 10.12: the dead per-window cloud transcription (behind «speechBlocked = true») is gone — the build has no cloud audio path at all;
    // speech comes from stored words / main-speech.ts (cloudAudioAllowedFor) / whisper.cpp
    expect(fm).not.toContain("transcribeAudio(");
    expect(fm).not.toContain("speechBlockedFor");
    expect(readFileSync("src/lib/video-editor/main-speech.ts", "utf8")).toContain("cloudAudioAllowedFor(i.business)");
  });
});
