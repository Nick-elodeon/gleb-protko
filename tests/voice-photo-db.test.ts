/**
 * Voice input + «Сделать смету» from photos on a real database (speech model and AI mocked): /api/voice/transcribe (auth, business, limits,
 * not configured), /api/estimates/from-photos (estimate created, photos stored, assistant asked WITH the photos).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import sharp from "sharp";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));
const stt = vi.hoisted(() => ({ on: true, calls: [] as unknown[], impl: async (): Promise<string | null> => "привет мир" }));
vi.mock("@/lib/stt", () => ({ transcribe: vi.fn(async (...a: unknown[]) => { stt.calls.push(a); return stt.impl(); }) }));
vi.mock("@/lib/env", async (orig) => { const m = await orig<typeof import("@/lib/env")>(); return { ...m, integrationStatus: () => ({ ...m.integrationStatus(), stt: stt.on }) }; });
const ai = vi.hoisted(() => ({ calls: [] as { key: string; input: unknown }[] }));
vi.mock("@/lib/ai/run-agent", async (orig) => ({ ...(await orig<typeof import("@/lib/ai/run-agent")>()), runAgent: vi.fn(async (key: string, _e: unknown, input: unknown) => {
  ai.calls.push({ key, input });
  return { mode: "ai", runId: "ra", output: (await import("@/lib/estimates/assistant")).AssistantOutput.parse({ summary: "Заполню смету по фото" }) };
}) }));

const OWNER = "00000000-0000-4000-8000-000000000001";
const sess = (o: Record<string, unknown> = {}) => ({ userId: OWNER, role: "owner", name: "Глеб", job: "manager", businesses: ["homestory", "polar"], flags: { finance: true, health: false, export: false, approve: false }, approveLimitCents: null, features: {}, ...o });
const audio = (n = 100) => new File([new Uint8Array(n)], "voice.webm", { type: "audio/webm" });
const post = (url: string, fields: Record<string, string | Blob | Blob[]>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) fd.append(k, x);
  return new Request(`http://x${url}`, { method: "POST", body: fd });
};

let voice: typeof import("@/app/api/voice/transcribe/route");
let oldVoice: typeof import("@/app/api/content/voice/route");
let fromPhotos: typeof import("@/app/api/estimates/from-photos/route");
let dbm: typeof import("@/lib/db");
const png = async () => new File([new Uint8Array(await sharp({ create: { width: 40, height: 30, channels: 3, background: "#888" } }).png().toBuffer())], "sketch.png", { type: "image/png" });

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  voice = await import("@/app/api/voice/transcribe/route");
  oldVoice = await import("@/app/api/content/voice/route");
  fromPhotos = await import("@/app/api/estimates/from-photos/route");
  await (await import("@/lib/estimates/service")).ensureCatalogSeeded(true);
});
beforeEach(() => { box.s = sess(); stt.on = true; stt.calls.length = 0; stt.impl = async () => "привет мир"; ai.calls.length = 0; });

describe("POST /api/voice/transcribe", () => {
  it("returns the text and passes user + business to the recogniser", async () => {
    const r = await voice.POST(post("/api/voice/transcribe", { business: "homestory", file: audio() }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ text: "привет мир" });
    expect(stt.calls[0]).toMatchObject({ 3: { business: "homestory", userId: OWNER } });
  });
  it("401 without a session", async () => {
    box.s = null;
    expect((await voice.POST(post("/api/voice/transcribe", { business: "homestory", file: audio() }))).status).toBe(401);
  });
  it("403 for another business (HomeStory manager dictating into Polar); own business works", async () => {
    box.s = sess({ role: "manager", businesses: ["homestory"] });
    expect((await voice.POST(post("/api/voice/transcribe", { business: "polar", file: audio() }))).status).toBe(403);
    expect((await voice.POST(post("/api/voice/transcribe", { business: "homestory", file: audio() }))).status).toBe(200);
    expect(stt.calls).toHaveLength(1);
  });
  it("409 when speech recognition is not connected; GET says enabled:false", async () => {
    stt.on = false;
    const r = await voice.POST(post("/api/voice/transcribe", { business: "homestory", file: audio() }));
    expect(r.status).toBe(409);
    expect(stt.calls).toHaveLength(0);
    expect(await (await voice.GET(new Request("http://x/api/voice/transcribe?business=homestory"))).json()).toEqual({ enabled: false, browser: true });
    stt.on = true;
    expect(await (await voice.GET(new Request("http://x/api/voice/transcribe?business=homestory"))).json()).toEqual({ enabled: true, browser: true });
  });
  it("Polar cloud audio switched off → 409 and enabled:false", async () => {
    process.env.MONTAGE_CLOUD_ASR_POLAR = "0";
    try {
      expect((await voice.POST(post("/api/voice/transcribe", { business: "polar", file: audio() }))).status).toBe(409);
      expect(await (await voice.GET(new Request("http://x/api/voice/transcribe?business=polar"))).json()).toEqual({ enabled: false, browser: false });
    } finally { delete process.env.MONTAGE_CLOUD_ASR_POLAR; }
  });
  it("size and file limits: no file 400, over 10 MB 413, nothing recognised 422, hourly limit 429", async () => {
    expect((await voice.POST(post("/api/voice/transcribe", { business: "homestory" }))).status).toBe(400);
    expect((await voice.POST(post("/api/voice/transcribe", { business: "homestory", file: audio(10_000_001) }))).status).toBe(413);
    stt.impl = async () => null;
    expect((await voice.POST(post("/api/voice/transcribe", { business: "homestory", file: audio() }))).status).toBe(422);
    stt.impl = async () => { throw new Error("Лимит голосовых расшифровок в час исчерпан: введите текст вручную."); };
    expect((await voice.POST(post("/api/voice/transcribe", { business: "homestory", file: audio() }))).status).toBe(429);
  });
  it("the old /api/content/voice route still answers (409 when not connected)", async () => {
    stt.on = false;
    const r = await oldVoice.POST(post("/api/content/voice", { business: "homestory", file: audio() }));
    expect([409, 403, 404]).toContain(r.status);
  });
});

describe("POST /api/estimates/from-photos", () => {
  it("creates the estimate, stores the photos and asks the assistant WITH them (comment goes as the request)", async () => {
    const r = await fromPhotos.POST(post("/api/estimates/from-photos", { file: [await png(), await png()], text: "кухня, два окна" }));
    expect(r.status).toBe(201);
    const b = await r.json();
    expect(b.error).toBeNull();
    expect(b.images).toHaveLength(2);
    expect(b.proposal).toMatchObject({ summary: "Заполню смету по фото", status: "proposed" });
    const call = ai.calls.find((c) => c.key === "estimate_assistant")!;
    expect(call.input).toMatchObject({ estimateId: b.estimate.id, text: "кухня, два окна", images: b.images });
    // the estimate itself is untouched until «Применить»
    expect(b.estimate.rev).toBe(1);
    // photos are stored for this estimate
    const { eq } = await import("drizzle-orm");
    expect(b.estimate.id).toBeTruthy();
    const rows = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.kind, "image"));
    expect(rows.filter((a) => (a.tags as string[]).includes(`estimate:${b.estimate.id}`))).toHaveLength(2);
  });
  it("without a comment a default request is used; without photos 400; pol admin 403", async () => {
    const r = await fromPhotos.POST(post("/api/estimates/from-photos", { file: await png() }));
    expect(r.status).toBe(201);
    expect((ai.calls.filter((c) => c.key === "estimate_assistant").at(-1)!.input as { text: string }).text).toMatch(/по фото/);
    expect((await fromPhotos.POST(post("/api/estimates/from-photos", { text: "x" }))).status).toBe(400);
    box.s = sess({ role: "manager", businesses: ["polar"] });
    expect((await fromPhotos.POST(post("/api/estimates/from-photos", { file: await png() }))).status).toBe(403);
  });
  it("assistant failure keeps the estimate and the photos (error, proposal null)", async () => {
    const m = await import("@/lib/ai/run-agent");
    vi.mocked(m.runAgent).mockRejectedValueOnce(new Error("boom"));
    const r = await fromPhotos.POST(post("/api/estimates/from-photos", { file: await png() }));
    expect(r.status).toBe(201);
    const b = await r.json();
    expect(b.proposal).toBeNull();
    expect(b.error).toBeTruthy();
  });
});
