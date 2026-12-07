/**
 * Background recognition of pool voice/video by the business of the material (owner 07.12): our own whisper.cpp (the sound stays on the
 * server, both brands). A bot batch is ingested BEFORE the brand button is tapped, so its business is null then: nothing is recognised;
 * tapping a brand queues it, «Общее» never. The plain transcript (goes to cloud models) is written only where the cloud gate allows it.
 * DB test; whisper and the queue are mocked.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb, useTestEnv } from "./setup-db";

const m = vi.hoisted(() => ({ whisper: vi.fn(), enqueue: vi.fn(), assetBuffer: vi.fn(), pcm: vi.fn() }));
vi.mock("@/lib/video-editor/whisper-local", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/whisper-local")>()), whisperAvailable: async () => true, whisperWordsRaw: m.whisper }));
vi.mock("@/lib/video", async (orig) => ({ ...(await orig<typeof import("@/lib/video")>()), speechPcmFromFile: m.pcm }));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<typeof import("@/lib/storage")>()), objectToFile: async () => "/tmp/none.mov" }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: m.enqueue }));
vi.mock("@/lib/assets", async (orig) => ({ ...(await orig<typeof import("@/lib/assets")>()), assetBuffer: m.assetBuffer }));

let dbm: typeof import("@/lib/db");
let tr: typeof import("@/lib/pool/transcribe");
let coll: typeof import("@/lib/pool/collections");
beforeAll(async () => {
  useTestEnv();
  dbm = await import("@/lib/db");
  tr = await import("@/lib/pool/transcribe");
  coll = await import("@/lib/pool/collections");
});
beforeEach(async () => {
  await resetDb();
  vi.resetAllMocks();
  m.whisper.mockResolvedValue({ words: [{ text: "Sveiki", start: 0.1, end: 0.5 }], language: "lv" });
  m.pcm.mockResolvedValue(new Float32Array(32_000));
  m.enqueue.mockResolvedValue("job");
  m.assetBuffer.mockResolvedValue(Buffer.from("voice"));
  delete process.env.MONTAGE_CLOUD_ASR_POLAR;
});
afterEach(() => { delete process.env.MONTAGE_CLOUD_ASR_POLAR; });

/** A bot batch with one voice file, its business not chosen yet (as on ingest). */
async function batch() {
  const { db, schema } = dbm;
  const [a] = await db().insert(schema.assets).values({ kind: "audio", storageKey: "pool/x/voice.ogg", mime: "audio/ogg", originalName: "voice.ogg" } as never).returning();
  const [mat] = await db().insert(schema.materialItems).values({ kind: "voice", assetId: a.id, business: null } as never).returning();
  const [c] = await db().insert(schema.materialCollections).values({} as never).returning();
  await db().insert(schema.materialCollectionItems).values({ collectionId: c.id, materialId: mat.id });
  return { assetId: a.id, materialId: mat.id, collectionId: c.id };
}

describe("pool recognition waits for the business", () => {
  it("ingest with the business still unknown: nothing is recognised", async () => {
    const b = await batch();
    expect(await tr.transcribeMaterialAudio(b.assetId)).toBe("blocked");
    expect(m.whisper).not.toHaveBeenCalled();
  });
  it("brand tapped HomeStory: queued; the job stores the words and the plain transcript", async () => {
    const b = await batch();
    await coll.setBatchAnswers(b.collectionId, { business: "homestory" }, { id: null });
    expect(m.enqueue).toHaveBeenCalledWith("transcribe-asset", { assetId: b.assetId }, expect.objectContaining({ singletonKey: `transcribe:${b.assetId}` }));
    expect(await tr.transcribeMaterialAudio(b.assetId)).toBe("transcribed");
    const [a] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, b.assetId));
    expect(a.transcript).toBe("Sveiki");
    const [w] = await dbm.db().select().from(dbm.schema.assetSpeech).where(eq(dbm.schema.assetSpeech.assetId, b.assetId));
    expect(w).toMatchObject({ language: expect.any(String), words: [{ text: "Sveiki", start: 0.1, end: 0.5 }] });
  });
  it("Polar: queued and recognised on our server, but the plain transcript stays empty without the switch (it would reach cloud models); «Общее»: nothing", async () => {
    const b = await batch();
    await coll.setBatchAnswers(b.collectionId, { business: "polar" }, { id: null });
    expect(m.enqueue).toHaveBeenCalledTimes(1);
    expect(await tr.transcribeMaterialAudio(b.assetId)).toBe("transcribed");
    const [a] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, b.assetId));
    expect(a.transcript).toBeNull();
    expect((await dbm.db().select().from(dbm.schema.assetSpeech)).length).toBe(1);
    m.enqueue.mockClear();
    await coll.setBatchAnswers(b.collectionId, { business: null }, { id: null });
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(await tr.transcribeMaterialAudio(b.assetId)).toBe("blocked");
  });
  it("the panel moves a material from «Общее» to HomeStory: queued", async () => {
    const b = await batch();
    const { patchMaterial } = await import("@/lib/pool/actions");
    const owner = { userId: null, role: "owner", job: "owner", businesses: ["polar", "homestory"], flags: {}, features: {} } as never;
    await patchMaterial(owner, b.materialId, { business: "homestory" });
    expect(m.enqueue).toHaveBeenCalledWith("transcribe-asset", { assetId: b.assetId }, expect.objectContaining({ singletonKey: `transcribe:${b.assetId}` }));
  });
});
