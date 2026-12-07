/**
 * Background pre-recognition queue (owner 07.12): a brand change (single / bulk) queues ONE job per file that can have speech, one file at a
 * time; photos, silent videos and already recognised files never go to the queue. DB test (own database with «test» in its name); the STT
 * provider, the ffmpeg step and pg-boss `enqueue` are mocked.
 */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb, useTestEnv } from "./setup-db";

const m = vi.hoisted(() => ({ transcribe: vi.fn(), enqueue: vi.fn(), assetBuffer: vi.fn(), sound: vi.fn() }));
vi.mock("@/lib/stt", () => ({ transcribe: m.transcribe }));
vi.mock("@/lib/video", async (orig) => ({ ...(await orig<typeof import("@/lib/video")>()), audioForSttIfAny: m.sound }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: m.enqueue }));
vi.mock("@/lib/assets", async (orig) => ({ ...(await orig<typeof import("@/lib/assets")>()), assetBuffer: m.assetBuffer }));

let dbm: typeof import("@/lib/db");
let tr: typeof import("@/lib/pool/transcribe");
const owner = { userId: null, role: "owner", job: "owner", businesses: ["polar", "homestory"], flags: {}, features: {} } as never;
beforeAll(async () => { useTestEnv(); dbm = await import("@/lib/db"); tr = await import("@/lib/pool/transcribe"); });
beforeEach(async () => {
  await resetDb();
  vi.resetAllMocks();
  delete process.env.MONTAGE_CLOUD_ASR_POLAR;
  m.transcribe.mockResolvedValue("Sveiki");
  m.assetBuffer.mockResolvedValue(Buffer.from("x"));
  m.sound.mockResolvedValue(Buffer.from("mp3"));
  m.enqueue.mockResolvedValue("job-id");
});

async function mat(kind: "photo" | "video" | "voice", extra: Record<string, unknown> = {}) {
  const { db, schema } = dbm;
  const [a] = await db().insert(schema.assets).values({ kind: kind === "photo" ? "image" : kind === "video" ? "video" : "audio", storageKey: `pool/x/${Math.random()}`, mime: "x/y", ...extra } as never).returning();
  const [mt] = await db().insert(schema.materialItems).values({ kind, assetId: a.id, business: null } as never).returning();
  return { assetId: a.id, materialId: mt.id };
}

describe("transcribe-asset queue", () => {
  it("is one file at a time: worker config localConcurrency 1 + batchSize 1, used by the worker", () => {
    expect(tr.TRANSCRIBE_WORKER).toEqual({ localConcurrency: 1, batchSize: 1 });
    expect(readFileSync("src/worker/index.ts", "utf8")).toContain("Q.transcribeAsset, { ...TRANSCRIBE_WORKER }");
  });

  it("bulk brand change: jobs only for files that can have speech, one singleton per asset", async () => {
    const { patchMaterial } = await import("@/lib/pool/actions");
    const video = await mat("video"), voice = await mat("voice"), photo = await mat("photo");
    const silent = await mat("video", { transcriptSkip: "no_audio" });
    const done = await mat("video", { transcript: "jau ir" });
    let queued = 0;
    for (const x of [video, voice, photo, silent, done]) queued += (await patchMaterial(owner, x.materialId, { business: "homestory" })).transcriptionQueued;
    expect(queued).toBe(2);
    const keys = m.enqueue.mock.calls.map((c) => c[2]?.singletonKey).sort();
    expect(keys).toEqual([`transcribe:${video.assetId}`, `transcribe:${voice.assetId}`].sort());
    expect(m.enqueue.mock.calls.every((c) => c[0] === "transcribe-asset" && c[2].singletonSeconds === tr.TRANSCRIBE_DEDUPE_SECONDS)).toBe(true);
  });

  it("a second click on the same files: the same keys are sent again (pg-boss drops them), nothing is counted as recognised twice", async () => {
    const a = await mat("voice");
    expect(await tr.queueMaterialTranscription([a.materialId], "homestory")).toBe(1);
    m.enqueue.mockResolvedValue(null); // pg-boss: a job with this singleton key already exists
    expect(await tr.queueMaterialTranscription([a.materialId, a.materialId], "homestory")).toBe(0);
    expect(m.enqueue.mock.calls.every((c) => c[2].singletonKey === `transcribe:${a.assetId}`)).toBe(true);
  });

  it("a silent video is skipped by the job, the reason is stored, and it is not queued again", async () => {
    const v = await mat("video");
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, v.materialId));
    m.sound.mockResolvedValue(null);
    expect(await tr.transcribeMaterialAudio(v.assetId)).toBe("silent");
    expect(m.transcribe).not.toHaveBeenCalled();
    const [a] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, v.assetId));
    expect(a.transcriptSkip).toBe("no_audio");
    expect(await tr.queueMaterialTranscription([v.materialId], "homestory")).toBe(0);
    expect(await tr.transcribeMaterialAudio(v.assetId)).toBe("silent");
    expect(m.sound).toHaveBeenCalledTimes(1);
  });

  it("an already recognised file: no job, no provider call; Polar without the switch: nothing", async () => {
    const d = await mat("voice", { transcript: "Sveiki" });
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, d.materialId));
    expect(await tr.queueMaterialTranscription([d.materialId], "homestory")).toBe(0);
    expect(await tr.transcribeMaterialAudio(d.assetId)).toBe("done");
    expect(m.transcribe).not.toHaveBeenCalled();
    const p = await mat("voice");
    expect(await tr.queueMaterialTranscription([p.materialId], "polar")).toBe(0);
    expect(m.enqueue).not.toHaveBeenCalled();
  });

  it("ingest never recognises inline: it queues (only when the business allows)", async () => {
    const x = await mat("video");
    expect(await tr.queueAssetTranscriptionIfAllowed(x.assetId)).toBe(false);
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, x.materialId));
    expect(await tr.queueAssetTranscriptionIfAllowed(x.assetId)).toBe(true);
    expect(m.transcribe).not.toHaveBeenCalled();
  });
});
