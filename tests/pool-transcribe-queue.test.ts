/**
 * Background pre-recognition (owner 07.12): a brand change (single / bulk) queues ONE job per file that can have speech, one file at a
 * time; photos, silent videos and files whose words are stored never go to the queue; the montage reuses stored words (same language) and
 * recognises only the missing ones; one whisper at a time, montage first. DB test (own database with «test» in its name); whisper.cpp, the
 * ffmpeg step and pg-boss `enqueue` are mocked.
 */
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb, useTestEnv } from "./setup-db";

const m = vi.hoisted(() => ({ whisper: vi.fn(), whisperRaw: vi.fn(), enqueue: vi.fn(), assetBuffer: vi.fn(), sound: vi.fn() }));
vi.mock("@/lib/video-editor/whisper-local", async (orig) => ({
  ...(await orig<typeof import("@/lib/video-editor/whisper-local")>()), whisperAvailable: async () => true, whisperWordsRaw: m.whisperRaw,
  whisperWords: m.whisper,
}));
vi.mock("@/lib/video", async (orig) => ({ ...(await orig<typeof import("@/lib/video")>()), speechPcmIfAny: m.sound }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: m.enqueue }));
vi.mock("@/lib/assets", async (orig) => ({ ...(await orig<typeof import("@/lib/assets")>()), assetBuffer: m.assetBuffer }));

let dbm: typeof import("@/lib/db");
let tr: typeof import("@/lib/pool/transcribe");
let sp: typeof import("@/lib/video-editor/speech-store");
const owner = { userId: null, role: "owner", job: "owner", businesses: ["polar", "homestory"], flags: {}, features: {} } as never;
beforeAll(async () => { useTestEnv(); dbm = await import("@/lib/db"); tr = await import("@/lib/pool/transcribe"); sp = await import("@/lib/video-editor/speech-store"); });
beforeEach(async () => {
  await resetDb();
  vi.resetAllMocks();
  delete process.env.MONTAGE_CLOUD_ASR_POLAR;
  m.whisperRaw.mockResolvedValue({ words: [{ text: "Sveiki", start: 0.1, end: 0.5 }], language: "lv" });
  m.whisper.mockResolvedValue({ words: [{ text: "Labdien", start: 0.2, end: 0.6 }], language: "lv" });
  m.assetBuffer.mockResolvedValue(Buffer.from("x"));
  m.sound.mockResolvedValue(new Float32Array(32_000));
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
    const done = await mat("video");
    await sp.saveSpeech(done.assetId, await tr.speechLanguageOf("homestory"), [{ text: "jau", start: 0, end: 0.3 }]);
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
    expect(m.whisperRaw).not.toHaveBeenCalled();
    const [a] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, v.assetId));
    expect(a.transcriptSkip).toBe("no_audio");
    expect(await tr.queueMaterialTranscription([v.materialId], "homestory")).toBe(0);
    expect(await tr.transcribeMaterialAudio(v.assetId)).toBe("silent");
    expect(m.sound).toHaveBeenCalledTimes(1);
  });

  it("stored words: the job is a no-op; words of another language are recognised again; Polar is allowed (our own whisper)", async () => {
    const d = await mat("voice");
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, d.materialId));
    const lang = await tr.speechLanguageOf("homestory");
    await sp.saveSpeech(d.assetId, lang, [{ text: "jau", start: 0, end: 0.3 }]);
    expect(await tr.queueMaterialTranscription([d.materialId], "homestory")).toBe(0);
    expect(await tr.transcribeMaterialAudio(d.assetId)).toBe("done");
    expect(m.whisperRaw).not.toHaveBeenCalled();
    await sp.saveSpeech(d.assetId, lang === "ru" ? "en" : "ru", [{ text: "уже", start: 0, end: 0.3 }]); // another language stored
    expect(await tr.transcribeMaterialAudio(d.assetId)).toBe("transcribed");
    expect(m.whisperRaw).toHaveBeenCalledTimes(1);
    const p = await mat("voice");
    expect(await tr.queueMaterialTranscription([p.materialId], "polar")).toBe(1);
  });

  it("ingest never recognises inline: it queues", async () => {
    const x = await mat("video");
    expect(await tr.queueAssetTranscriptionIfAllowed(x.assetId)).toBe(false);
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, x.materialId));
    expect(await tr.queueAssetTranscriptionIfAllowed(x.assetId)).toBe(true);
    expect(m.whisperRaw).not.toHaveBeenCalled();
  });
});

describe("montage reuses stored words", () => {
  const clip = (assetId: string) => ({ m: { assetId }, pcm: new Float32Array(16_000 * 3).fill(0.3), spans: [{ start: 0, end: 3 }], words: [] as { text: string }[] });
  it("stored words are used without a whisper call, the missing ones are recognised (and stored), another language is recognised again", async () => {
    const { recogniseClips, storedSpeechMaterialIds } = await import("@/lib/video-editor/from-materials");
    const have = await mat("video"), miss = await mat("video"), other = await mat("video");
    await sp.saveSpeech(have.assetId, "lv", [{ text: "Sveiki", start: 0.2, end: 0.6 }]);
    await sp.saveSpeech(other.assetId, "ru", [{ text: "Привет", start: 0.2, end: 0.6 }]);
    const clips = [clip(have.assetId), clip(miss.assetId), clip(other.assetId)] as unknown as Array<{ words: { text: string }[] }>;
    await recogniseClips(clips as never, "lv");
    expect(clips[0].words.map((w) => w.text)).toEqual(["Sveiki"]);
    expect(m.whisper).toHaveBeenCalledTimes(2); // miss + other (language mismatch), never the stored one
    expect(clips[1].words.map((w) => w.text)).toEqual(["Labdien"]);
    expect(m.whisper.mock.calls.every((c) => c[2] === "lv" && c[3] === "montage")).toBe(true);
    expect((await sp.storedSpeech([miss.assetId, other.assetId], "lv")).size).toBe(2); // saved for the next montage
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, have.materialId));
    const fresh = await mat("video");
    expect(await storedSpeechMaterialIds("homestory", [have.materialId, fresh.materialId], "lv")).toEqual([have.materialId]);
    expect(await storedSpeechMaterialIds("homestory", [have.materialId], "ru")).toEqual([]);
  });
});

describe("one whisper at a time, montage first", () => {
  it("a montage request that arrives after a background one runs before it", async () => {
    const { withWhisperSlot } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    const order: string[] = [];
    let release!: () => void;
    const first = withWhisperSlot("background", () => new Promise<void>((r) => { release = r; order.push("run:first"); }), { useDb: false });
    await new Promise((r) => setTimeout(r, 10));
    const bg = withWhisperSlot("background", async () => { order.push("run:background"); }, { useDb: false });
    const mt = withWhisperSlot("montage", async () => { order.push("run:montage"); }, { useDb: false });
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(["run:first"]); // nothing starts beside the running one
    release();
    await Promise.all([first, bg, mt]);
    expect(order).toEqual(["run:first", "run:montage", "run:background"]);
  });
  it("across processes: the advisory lock is held while a run is going, and the background job waits for it", async () => {
    const { withWhisperSlot } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    const order: string[] = [];
    let release!: () => void;
    const mt = withWhisperSlot("montage", () => new Promise<void>((r) => { release = r; order.push("montage"); }));
    await new Promise((r) => setTimeout(r, 300));
    const { sql } = await import("drizzle-orm");
    const got = await dbm.db().transaction(async (tx) => (await tx.execute(sql`select pg_try_advisory_xact_lock(7340017) as ok`) as unknown as Array<{ ok: boolean }>)[0].ok);
    expect(got).toBe(false); // another process cannot take it
    release(); await mt;
    await withWhisperSlot("background", async () => { order.push("background"); }, { pollMs: 50 });
    expect(order).toEqual(["montage", "background"]);
  });
});
