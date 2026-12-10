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

const m = vi.hoisted(() => ({ whisperRaw: vi.fn(), slot: vi.fn(), enqueue: vi.fn(), assetBuffer: vi.fn(), sound: vi.fn() }));
vi.mock("@/lib/video-editor/whisper-local", async (orig) => {
  const real = await orig<typeof import("@/lib/video-editor/whisper-local")>();
  m.slot.mockImplementation(real.withWhisperSlot);
  return { ...real, whisperAvailable: async () => true, whisperWordsRaw: m.whisperRaw, withWhisperSlot: m.slot };
});
vi.mock("@/lib/video", async (orig) => ({ ...(await orig<typeof import("@/lib/video")>()), speechPcmFromFile: m.sound }));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<typeof import("@/lib/storage")>()), objectToFile: async () => "/tmp/none.mov" }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: m.enqueue }));
vi.mock("@/lib/assets", async (orig) => ({ ...(await orig<typeof import("@/lib/assets")>()), assetBuffer: m.assetBuffer }));

let dbm: typeof import("@/lib/db");
let tr: typeof import("@/lib/pool/transcribe");
let sp: typeof import("@/lib/video-editor/speech-store");
const ownerS = { userId: null, role: "owner", job: "owner", businesses: ["polar", "homestory"], flags: {}, features: {} } as never;
const owner = { userId: null, role: "owner", job: "owner", businesses: ["polar", "homestory"], flags: {}, features: {} } as never;
beforeAll(async () => { useTestEnv(); dbm = await import("@/lib/db"); tr = await import("@/lib/pool/transcribe"); sp = await import("@/lib/video-editor/speech-store"); });
beforeEach(async () => {
  await resetDb();
  vi.resetAllMocks();
  m.slot.mockImplementation((await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local")).withWhisperSlot);
  delete process.env.MONTAGE_CLOUD_ASR_POLAR;
  m.whisperRaw.mockResolvedValue({ words: [{ text: "Sveiki", start: 0.1, end: 0.5 }], language: "lv" });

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

  it("words already stored and the cloud gate allows (HomeStory): the plain transcript is made from them, with no job and no whisper", async () => {
    const d = await mat("video");
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, d.materialId));
    await sp.saveSpeech(d.assetId, await tr.speechLanguageOf("homestory"), [{ text: "Sveiki", start: 0, end: 0.3 }, { text: "visiem", start: 0.3, end: 0.6 }]);
    expect(await tr.queueMaterialTranscription([d.materialId], "homestory")).toBe(0);
    expect(m.enqueue).not.toHaveBeenCalled();
    const [a] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, d.assetId));
    expect(a.transcript).toBe("Sveiki visiem");
    // the job path does the same (words made by a montage after the job was queued)
    const e = await mat("video");
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, e.materialId));
    await sp.saveSpeech(e.assetId, await tr.speechLanguageOf("homestory"), [{ text: "Labdien", start: 0, end: 0.3 }]);
    expect(await tr.transcribeMaterialAudio(e.assetId)).toBe("done");
    const [b] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, e.assetId));
    expect(b.transcript).toBe("Labdien");
    expect(m.whisperRaw).not.toHaveBeenCalled();
    // Polar without the switch: the words are there, the plain transcript stays empty
    const p = await mat("video");
    await dbm.db().update(dbm.schema.materialItems).set({ business: "polar" }).where(eq(dbm.schema.materialItems.id, p.materialId));
    await sp.saveSpeech(p.assetId, await tr.speechLanguageOf("polar"), [{ text: "x", start: 0, end: 0.3 }]);
    await tr.queueMaterialTranscription([p.materialId], "polar");
    const [c] = await dbm.db().select().from(dbm.schema.assets).where(eq(dbm.schema.assets.id, p.assetId));
    expect(c.transcript).toBeNull();
  });

  it("expiry of the job covers waiting for the slot and a long file (≥ 3 h)", () => {
    expect(readFileSync("src/lib/queue.ts", "utf8")).toMatch(/Q\.transcribeAsset\) return b\.send\(name, data, \{ retryLimit: 1, retryDelay: 120, expireInSeconds: 4 \* 3600/);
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
    expect(m.whisperRaw).toHaveBeenCalledTimes(2); // miss + other (language mismatch), never the stored one
    expect(m.slot).toHaveBeenCalledTimes(1); // ONE slot for the whole montage, not one per clip
    expect(m.slot.mock.calls[0][0]).toBe("montage");
    expect(clips[1].words.map((w) => w.text)).toEqual(["Sveiki"]);
    expect(m.whisperRaw.mock.calls.every((c) => c[2] === "lv")).toBe(true);
    expect((await sp.storedSpeech([miss.assetId, other.assetId], "lv")).size).toBe(2); // saved for the next montage
    await dbm.db().update(dbm.schema.materialItems).set({ business: "homestory" }).where(eq(dbm.schema.materialItems.id, have.materialId));
    const fresh = await mat("video");
    expect(await storedSpeechMaterialIds(ownerS, "homestory", [have.materialId, fresh.materialId], "lv")).toEqual([have.materialId]);
    expect(await storedSpeechMaterialIds(ownerS, "homestory", [have.materialId], "ru")).toEqual([]);
  });
});

describe("GET ?stored= follows the pool read rules", () => {
  it("another business, a viewer without the data class, and «Общее» only for who may read it", async () => {
    const { storedSpeechMaterialIds } = await import("@/lib/video-editor/from-materials");
    const own = await mat("video"), foreign = await mat("video"), priv = await mat("video"), common = await mat("video");
    for (const [x, b, cls] of [[own, "homestory", "C1"], [foreign, "polar", "C1"], [priv, "homestory", "C2"], [common, null, "C1"]] as const) {
      await dbm.db().update(dbm.schema.materialItems).set({ business: b }).where(eq(dbm.schema.materialItems.id, x.materialId));
      await dbm.db().update(dbm.schema.assets).set({ dataClass: cls }).where(eq(dbm.schema.assets.id, x.assetId));
      await sp.saveSpeech(x.assetId, "lv", [{ text: "a", start: 0, end: 0.2 }]);
    }
    const ids = [own, foreign, priv, common].map((x) => x.materialId);
    const hs = { userId: null, role: "staff", job: "smm", businesses: ["homestory"], flags: {}, features: {} } as never;
    const viewer = { userId: null, role: "viewer", job: "viewer", businesses: ["homestory"], flags: {}, features: {} } as never;
    expect((await storedSpeechMaterialIds(hs, "homestory", ids, "lv")).sort()).toEqual([own.materialId, priv.materialId, common.materialId].sort());
    // a viewer does not get the original of a material with people (C2); another business never
    expect((await storedSpeechMaterialIds(viewer, "homestory", ids, "lv")).sort()).toEqual([own.materialId, common.materialId].sort());
    expect(await storedSpeechMaterialIds(ownerS, "homestory", ids, "lv")).not.toContain(foreign.materialId);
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
  it("10.12 in this process: a background run going on when a montage starts waiting is told to stop; the montage runs next", async () => {
    const { withWhisperSlot, WhisperAborted } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    const order: string[] = [];
    const bg = withWhisperSlot("background", (signal) => new Promise<void>((_ok, fail) => {
      order.push("bg:start");
      signal.addEventListener("abort", () => { order.push("bg:stopped"); fail(signal.reason); });
    }), { useDb: false, pollMs: 20 });
    await new Promise((r) => setTimeout(r, 10));
    let waited = -1;
    const mt = withWhisperSlot("montage", async () => { order.push("montage"); }, { useDb: false, onWait: (ms) => { waited = ms; } });
    await expect(bg).rejects.toBeInstanceOf(WhisperAborted);
    await mt;
    expect(order).toEqual(["bg:start", "bg:stopped", "montage"]);
    expect(waited).toBeGreaterThanOrEqual(0);
    expect(waited).toBeLessThan(1000);
  });
  it("10.12 across processes: the background does not START a file while a person waits (priority key), and starts once they are served", async () => {
    const { withWhisperSlot, PRIORITY_KEY } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    const { sql } = await import("drizzle-orm");
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let holding!: () => void;
    const took = new Promise<void>((r) => { holding = r; });
    // another process: a caption job waiting for / using the slot holds the priority key shared
    const other = dbm.db().transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock_shared(${PRIORITY_KEY})`); holding(); await held; });
    await took;
    let started = false;
    const bg = withWhisperSlot("background", async () => { started = true; }, { pollMs: 30 });
    await new Promise((r) => setTimeout(r, 300));
    expect(started).toBe(false);
    release(); await other;
    await bg;
    expect(started).toBe(true);
  });
  it("the background is never starved: after `maxYieldMs` of people waiting it starts anyway", async () => {
    const { withWhisperSlot, PRIORITY_KEY } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    const { sql } = await import("drizzle-orm");
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let holding!: () => void;
    const took = new Promise<void>((r) => { holding = r; });
    const other = dbm.db().transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock_shared(${PRIORITY_KEY})`); holding(); await held; });
    await took;
    let started = false;
    await withWhisperSlot("background", async () => { started = true; }, { pollMs: 30, maxYieldMs: 150, preemptible: false });
    expect(started).toBe(true);
    release(); await other;
  });
  it("across processes: a running background file is stopped as soon as a person starts waiting (another connection takes the priority key)", async () => {
    const { withWhisperSlot, PRIORITY_KEY, WhisperAborted } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    const { sql } = await import("drizzle-orm");
    let running!: () => void;
    const isRunning = new Promise<void>((r) => { running = r; });
    const bg = withWhisperSlot("background", (signal) => new Promise<void>((_ok, fail) => { running(); signal.addEventListener("abort", () => fail(signal.reason)); }), { pollMs: 50 });
    await isRunning;
    const t0 = Date.now();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const other = dbm.db().transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock_shared(${PRIORITY_KEY})`); await held; });
    const err = await bg.catch((e) => e);
    expect(err).toBeInstanceOf(WhisperAborted);
    expect((err as Error).message).toBe("PREEMPTED");
    expect(Date.now() - t0).toBeLessThan(3000);
    release(); await other;
  });
  it("a montage waiting for the slot gives up when its caller does (deadline): no run, WhisperAborted", async () => {
    const { withWhisperSlot, WhisperAborted } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    let release!: () => void;
    const first = withWhisperSlot("montage", () => new Promise<void>((r) => { release = r; }), { useDb: false });
    await new Promise((r) => setTimeout(r, 10));
    const ac = new AbortController();
    let ran = false;
    const second = withWhisperSlot("montage", async () => { ran = true; }, { useDb: false, signal: ac.signal });
    ac.abort();
    await expect(second).rejects.toBeInstanceOf(WhisperAborted);
    release(); await first;
    expect(ran).toBe(false);
  });
  it("the pool job: a file stopped for a person is tried again (and recognised), not lost", async () => {
    const { WhisperAborted } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    const { db, schema } = dbm;
    const v = await mat("video");
    await db().update(schema.materialItems).set({ business: "homestory" } as never).where(eq(schema.materialItems.id, v.materialId));
    m.whisperRaw.mockRejectedValueOnce(new WhisperAborted("PREEMPTED"));
    expect(await tr.transcribeMaterialAudio(v.assetId)).toBe("transcribed");
    expect(m.whisperRaw).toHaveBeenCalledTimes(2);
    expect(m.slot.mock.calls.map((c) => c[2]?.preemptible)).toEqual([true, true]);
    expect(tr.TRANSCRIBE_MAX_PREEMPTIONS).toBeGreaterThanOrEqual(1);
  });
});
