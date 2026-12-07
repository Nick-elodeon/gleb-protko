/**
 * Owner's rule for a Polar voice on the OpenAI / ElevenLabs path (stt.ts): only with MONTAGE_CLOUD_ASR_POLAR=1, like Gemini.
 * Paths: stt.transcribe itself (bot voice notes, worker ingest of pool video/audio), /api/content/voice, worker/index.ts (source).
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useTestEnv } from "./setup-db";

vi.mock("@/lib/db", () => ({ db: () => ({ insert: () => ({ values: async () => undefined }) }), schema: { aiRuns: {} } }));
vi.mock("@/lib/content/carousel/guard", async (orig) => ({ ...(await orig<typeof import("@/lib/content/carousel/guard")>()), guard: vi.fn(async () => ({ userId: "u1" })) }));

let stt: typeof import("@/lib/stt");
let envm: typeof import("@/lib/env");
const fetchMock = vi.fn();
beforeAll(async () => {
  useTestEnv();
  stt = await import("@/lib/stt");
  envm = await import("@/lib/env");
});
beforeEach(() => {
  process.env.STT_PROVIDER = "openai"; process.env.OPENAI_API_KEY = "sk-test"; delete process.env.MONTAGE_CLOUD_ASR_POLAR;
  envm.resetEnvCache();
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ text: "Sveiki" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); delete process.env.MONTAGE_CLOUD_ASR_POLAR; delete process.env.STT_PROVIDER; delete process.env.OPENAI_API_KEY; envm.resetEnvCache(); });

describe("stt.transcribe (bot, worker ingest)", () => {
  it("Polar audio: no request to the provider without the switch; with it, and for HomeStory or no business, as before", async () => {
    expect(await stt.transcribe(Buffer.from("x"), "a.mp3", "audio/mpeg", { business: "polar" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await stt.transcribe(Buffer.from("x"), "a.mp3", "audio/mpeg", { business: "homestory" })).toBe("Sveiki");
    expect(await stt.transcribe(Buffer.from("x"), "a.mp3", "audio/mpeg", {})).toBe("Sveiki");
    process.env.MONTAGE_CLOUD_ASR_POLAR = "1";
    expect(await stt.transcribe(Buffer.from("x"), "a.mp3", "audio/mpeg", { business: "polar" })).toBe("Sveiki");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe("/api/content/voice", () => {
  const post = async (business: string) => {
    const { POST } = await import("@/app/api/content/voice/route");
    const form = new FormData();
    form.set("business", business);
    form.set("file", new File([new Uint8Array(100)], "voice.webm", { type: "audio/webm" }));
    return (POST as unknown as (r: Request) => Promise<Response>)(new Request("http://x/api/content/voice", { method: "POST", body: form }));
  };
  it("Polar: refused with words, nothing sent; HomeStory: recognised", async () => {
    const r = await post("polar");
    expect(r.status).toBe(409);
    expect(JSON.stringify(await r.json())).toMatch(/Polar/u);
    expect(fetchMock).not.toHaveBeenCalled();
    const h = await post("homestory");
    expect(h.status).toBe(200);
    expect(await h.json()).toMatchObject({ text: "Sveiki" });
  });
});

describe("worker ingest (source)", () => {
  it("the worker transcribes only through lib/pool/transcribe (business of the material, null = no cloud), never stt directly", () => {
    const w = readFileSync("src/worker/index.ts", "utf8");
    expect(w).toContain("await queueAssetTranscriptionIfAllowed(a.id)");
    expect(w).toContain("Q.transcribeAsset");
    expect(w).not.toMatch(/from "@\/lib\/stt"/u);
    const t = readFileSync("src/lib/pool/transcribe.ts", "utf8");
    expect(t).toContain("materialAudioMayGoToCloud(business)) await db().update(schema.assets).set({ transcript: text })");
    expect(t).not.toMatch(/from "@\/lib\/stt"/u);
  });
});
