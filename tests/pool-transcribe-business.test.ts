/**
 * Cloud STT of pool videos by the business of the material (owner 07.12). A bot batch is ingested BEFORE the brand button is tapped, so
 * its business is null then: no provider call; tapping HomeStory queues the transcription, Polar does not (unless the switch), «Общее»
 * never. DB test; the STT provider and the queue are mocked.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb, useTestEnv } from "./setup-db";

const m = vi.hoisted(() => ({ transcribe: vi.fn(), enqueue: vi.fn(), assetBuffer: vi.fn() }));
vi.mock("@/lib/stt", () => ({ transcribe: m.transcribe }));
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
  m.transcribe.mockResolvedValue("Sveiki");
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

describe("pool transcription waits for the business", () => {
  it("ingest with the business still unknown: no provider call", async () => {
    const b = await batch();
    expect(await tr.transcribeMaterialAudio(b.assetId)).toBe("blocked");
    expect(m.transcribe).not.toHaveBeenCalled();
  });
  it("brand tapped HomeStory: the transcription is queued, and the job stores the transcript", async () => {
    const b = await batch();
    await coll.setBatchAnswers(b.collectionId, { business: "homestory" }, { id: null });
    expect(m.enqueue).toHaveBeenCalledWith("transcribe-asset", { assetId: b.assetId }, expect.objectContaining({ singletonKey: `transcribe:${b.assetId}` }));
    expect(await tr.transcribeMaterialAudio(b.assetId)).toBe("transcribed");
    const [a] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, b.assetId));
    expect(a.transcript).toBe("Sveiki");
  });
  it("brand tapped Polar: nothing queued (no switch); «Общее»: nothing; Polar with the switch: queued", async () => {
    const b = await batch();
    await coll.setBatchAnswers(b.collectionId, { business: "polar" }, { id: null });
    await coll.setBatchAnswers(b.collectionId, { business: null }, { id: null });
    expect(m.enqueue).not.toHaveBeenCalled();
    expect(await tr.transcribeMaterialAudio(b.assetId)).toBe("blocked");
    process.env.MONTAGE_CLOUD_ASR_POLAR = "1";
    await coll.setBatchAnswers(b.collectionId, { business: "polar" }, { id: null });
    expect(m.enqueue).toHaveBeenCalledTimes(1);
    expect(m.transcribe).not.toHaveBeenCalled();
  });
  it("the panel moves a material from «Общее» to HomeStory: queued", async () => {
    const b = await batch();
    const { patchMaterial } = await import("@/lib/pool/actions");
    const owner = { userId: null, role: "owner", job: "owner", businesses: ["polar", "homestory"], flags: {}, features: {} } as never;
    await patchMaterial(owner, b.materialId, { business: "homestory" });
    expect(m.enqueue).toHaveBeenCalledWith("transcribe-asset", { assetId: b.assetId }, expect.objectContaining({ singletonKey: `transcribe:${b.assetId}` }));
  });
});
