/**
 * Owner 12.12 (prod, 2 cores): an already-edited Polar reel, 4:19, «Смонтировать» + «не резать» sat at the «speech» step for 12+ minutes
 * with the bar frozen at 25 %. What the code did and what it does now:
 *   - the loop guard judged the compression ratio of the WHOLE 258 s text: the ratio of speech grows with its length, so a long reel was
 *     «too repetitive» and was decoded a second time, whole, with beam 5 (3–5× slower than greedy) → now per 30 s window, the beam retry
 *     bounded (a fifth of the clip, ≤ 4 stretches), a long clip never re-decoded whole;
 *   - the limit was 5× the sound (21.5 min) and a timed-out run was not killed (it kept the one whisper slot) → 1 min + 2.5×, killed;
 *   - «не резать»: the draft (the same sound) was recognised a second time after a failure → never;
 *   - the build's speech step reported no progress (the bar filled half its range by time, then stood) → whisper.cpp's percent goes through;
 *   - the background queue (recognition at upload) had no limit scaled to a long file → it has; the build takes words it stored, even
 *     ones stored while the build waited for the slot;
 *   - the Polar quick text fix: one call over a whole reel ran into its 20 s limit → pieces, all at once, the same 20 s;
 *   - a build that never ends → a hard ceiling with a human message.
 * Pure tests plus a DB test (own database with «test» in its name); whisper.cpp, ffmpeg, the AI and pg-boss are mocked.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb, useTestEnv } from "./setup-db";
import { compressionRatio, guardWords, COMPRESSION_LIMIT } from "@/lib/montage/asr-guard";

const m = vi.hoisted(() => ({ whisperRaw: vi.fn(), slot: vi.fn(), enqueue: vi.fn(), sound: vi.fn(), askJson: vi.fn() }));
vi.mock("@/lib/video-editor/whisper-local", async (orig) => {
  const real = await orig<typeof import("@/lib/video-editor/whisper-local")>();
  m.slot.mockImplementation(real.withWhisperSlot);
  return { ...real, whisperAvailable: async () => true, whisperWordsRaw: m.whisperRaw, withWhisperSlot: m.slot };
});
vi.mock("@/lib/video", async (orig) => ({ ...(await orig<typeof import("@/lib/video")>()), speechPcmFromFile: m.sound }));
vi.mock("@/lib/storage", async (orig) => ({ ...(await orig<typeof import("@/lib/storage")>()), objectToFile: async () => "/tmp/none.mov" }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: m.enqueue }));
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), askJson: m.askJson }));

/** A spoken Polar talk: the same club phrases come back, as a person talking for 4 minutes does. 258.6 s, ~600 words. */
const PHRASES = ["Labrīt, šodien mēs esam Polar Recovery Club Piņķos.", "Pirts un ledus vanna ir labākais veids, kā atjaunoties.", "Tas ir ļoti labi jūsu ķermenim.", "Pēc treniņa muskuļi atslābst un prāts kļūst mierīgs.", "Ūdens temperatūra šodien ir trīs grādi.", "Mēs sākam ar elpošanu, lēni un mierīgi.", "Jūs jutīsiet enerģiju visu dienu.", "Atnāciet un pamēģiniet paši.", "Sauna ir karsta, apmēram astoņdesmit grādi.", "Tad divas minūtes aukstajā ūdenī.", "Un tad atkal atpakaļ pirtī.", "Tā mēs atkārtojam trīs reizes.", "Miegs pēc tam ir daudz labāks.", "Stress pazūd, un nogurums arī.", "Mūsu komanda jums visu parādīs.", "Piesakieties mūsu mājaslapā vai zvaniet.", "Mēs strādājam katru dienu no rīta līdz vakaram.", "Ezers ir tieši blakus, daba ir brīnišķīga.", "Ziemā ir īpaši skaisti, kad ir sniegs.", "Vasarā var peldēt ezerā.", "Draugi un ģimene ir laipni gaidīti.", "Mēs ticam, ka atjaunošanās ir svarīga katram.", "Sirds strādā labāk, asinis cirkulē.", "Tas nav grūti, tas ir patīkami.", "Pirmā reize var būt neierasta.", "Bet pēc otrās reizes jūs to mīlēsiet.", "Ņemiet līdzi dvieli un čības.", "Pārējo mēs nodrošināsim.", "Sekojiet mums sociālajos tīklos.", "Uz tikšanos Polar klubā!"];
const DURATION = 258.6;
function talk(n = 600) {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const out: string[] = [];
  while (out.length < n) out.push(...PHRASES[Math.floor(rnd() * PHRASES.length)].split(" "));
  const step = (DURATION - 2) / n;
  return out.slice(0, n).map((text, i) => ({ text, start: +(1 + i * step).toFixed(3), end: +(1 + i * step + step * 0.8).toFixed(3) }));
}
/** «ka varu,» ×40 over 4 s at `at` (a real whisper loop). */
const loopAt = (at: number) => Array.from({ length: 40 }, (_, k) => ({ text: k % 2 ? "varu," : "ka", start: +(at + k * 0.1).toFixed(2), end: +(at + k * 0.1 + 0.08).toFixed(2) }));

describe("the loop guard on a long reel (asr-guard, whisper-local guardedDecode)", () => {
  it("a 4:19 talk is not «too repetitive» just because it is long: the ratio is measured per 30 s window, as Whisper does", () => {
    const words = talk();
    // the old rule: the whole text's ratio — far past 2.4 for a long talk with nothing wrong in it
    expect(compressionRatio(words.map((w) => w.text).join(" "))).toBeGreaterThan(COMPRESSION_LIMIT);
    const g = guardWords(words, { duration: DURATION });
    expect(g.significant).toBe(false);
    expect(g.spans).toEqual([]);
    expect(g.compression).toBeLessThan(COMPRESSION_LIMIT);
  });

  it("greedy only: a clean long reel is decoded ONCE (no beam pass over the whole clip)", async () => {
    const { guardedDecode, whisperDecodeArgs } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    expect(whisperDecodeArgs(false)).toEqual(expect.arrayContaining(["-bs", "1", "-bo", "1"]));
    const calls: Array<{ beam: boolean; span?: unknown }> = [];
    const r = await guardedDecode(async (beam, span) => { calls.push({ beam, span }); return { words: talk(), language: "lv" }; }, DURATION);
    expect(calls).toEqual([{ beam: false, span: undefined }]);
    expect(r.words.length).toBe(600);
  });

  it("loops in a long reel: only the flagged stretches with beam 5, within the budget (≤ a fifth of the clip, ≤ 4 stretches), never the whole clip", async () => {
    const { guardedDecode, retryBudgetSec, RETRY } = await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local");
    // a loop replaces the speech of its 4 s (as whisper does)
    const at = [20, 50, 80, 110, 140, 170, 200, 230];
    const base = talk().filter((w) => !at.some((a) => w.start >= a - 0.2 && w.start < a + 4.2));
    const loops = at.flatMap(loopAt);
    const all = [...base, ...loops].sort((a, b) => a.start - b.start);
    const calls: Array<{ beam: boolean; span?: { start: number; end: number } }> = [];
    const lines: string[] = [];
    await guardedDecode(async (beam, span) => { calls.push({ beam, span }); return { words: span ? [{ text: "Atnāciet", start: span.start + 0.2, end: span.start + 0.6 }] : all, language: "lv" }; }, DURATION, false, (l) => lines.push(l));
    const beams = calls.filter((c) => c.beam);
    expect(calls[0]).toEqual({ beam: false, span: undefined });
    expect(beams.length).toBe(RETRY.maxSpans);
    expect(beams.every((c) => c.span && c.span.end - c.span.start < 10)).toBe(true);
    expect(beams.reduce((n, c) => n + c.span!.end - c.span!.start, 0)).toBeLessThanOrEqual(retryBudgetSec(DURATION));
    // the stretches over the budget are said in the log (greedy words kept there)
    expect(lines.join("\n")).toMatch(/over the beam budget/u);
  });
});

describe("time limits scale with the length; a stuck build ends", () => {
  it("whisper: 1 min + 2.5× the sound (4:19 → 11.75 min, was 21.5); one limit for the editor, the build and the background queue", async () => {
    const { whisperTimeoutMs } = await import("@/lib/video-editor/whisper-timeout");
    const { engineTimeoutMs } = await import("@/lib/video-editor/speech-engines");
    expect(whisperTimeoutMs(DURATION)).toBe(60_000 + DURATION * 2_500);
    expect(whisperTimeoutMs(DURATION)).toBeLessThan(DURATION * 5_000);
    expect(whisperTimeoutMs(600)).toBe(1_560_000);
    expect(whisperTimeoutMs(10)).toBe(180_000);
    for (const s of [30, 120, 258.6, 600]) expect(engineTimeoutMs("whisper", s)).toBe(whisperTimeoutMs(s));
    expect(whisperTimeoutMs(600)).toBeGreaterThan(whisperTimeoutMs(300));
    const tr = readFileSync("src/lib/pool/transcribe.ts", "utf8");
    expect(tr).toMatch(/timeoutMs = whisperTimeoutMs\(seconds\)/u);
    expect(tr).toMatch(/\{ signal, timeoutMs, budgetMs: timeoutMs/u);
  });

  it("the build's hard ceiling: 20 min + 4× the speech, ≤ 90 min, above the speech limit; a human message", async () => {
    const { buildCeilingMs } = await import("@/lib/video-editor/from-materials");
    const { whisperTimeoutMs } = await import("@/lib/video-editor/whisper-timeout");
    expect(buildCeilingMs(DURATION)).toBe(20 * 60_000 + DURATION * 4_000);
    expect(buildCeilingMs(DURATION)).toBeGreaterThan(whisperTimeoutMs(DURATION) + 10 * 60_000);
    expect(buildCeilingMs(1800)).toBe(90 * 60_000);
    const ru = JSON.parse(readFileSync("src/messages/ru/montage.json", "utf8")) as Record<string, string>;
    expect(ru["montage.build.ceiling"]).toMatch(/\{min\} мин/u);
    const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(fm).toMatch(/setTimeout\(stop, ceilingMs\)/u);
    // «не резать»: no second identical recognition of the draft
    expect(fm).toMatch(/keepWhole \|\| speechFailed === "timeout"/u);
  });

  it("a run past its limit is KILLED (its signal aborts) and the result says «timeout» — never a run left holding the slot", async () => {
    vi.useFakeTimers();
    try {
      const { recogniseMainOnServer } = await import("@/lib/video-editor/main-speech");
      const { whisperTimeoutMs } = await import("@/lib/video-editor/whisper-timeout");
      let killed = false;
      const pcm = new Float32Array(Math.round(16_000 * DURATION));
      const p = recogniseMainOnServer({ pcm, assetId: null, materialId: "m" }, { business: "polar", language: "lv", userId: null }, {
        stored: async () => null, save: async () => undefined, whisper: async () => true, cloudProvider: async () => null, gemini: async () => false,
        run: (_e, i) => new Promise((_ok, fail) => i.signal!.addEventListener("abort", () => { killed = true; fail(new Error("WHISPER_ABORTED")); })),
      });
      await vi.advanceTimersByTimeAsync(whisperTimeoutMs(DURATION) + 1000);
      const r = await p;
      expect(killed).toBe(true);
      expect(r).toMatchObject({ words: [], via: "none", failed: "timeout" });
    } finally { vi.useRealTimers(); }
  });
});

describe("honest progress: whisper.cpp's percent → the build's job → the start screen", () => {
  it("main speech: the engine's 0..1 reaches the caller (never a frozen bar)", async () => {
    const { recogniseMainOnServer } = await import("@/lib/video-editor/main-speech");
    const seen: number[] = [];
    const pcm = new Float32Array(16_000 * 3);
    await recogniseMainOnServer({ pcm, assetId: null, materialId: "m" }, { business: "polar", language: "lv", userId: null, onProgress: (p) => seen.push(p) }, {
      stored: async () => null, save: async () => undefined, whisper: async () => true, cloudProvider: async () => null, gemini: async () => false,
      run: async (_e, i) => { for (const p of [0.1, 0.45, 0.8]) i.onProgress?.(p); return { words: [{ text: "Labrīt", start: 0.3, end: 0.8 }], name: "whisper.cpp" }; },
    });
    expect(seen.slice(0, 3)).toEqual([0.1, 0.45, 0.8]);
    expect(seen[seen.length - 1]).toBe(1);
  });

  it("the start screen's percent follows the step's progress; without it, the old time fill (capped at half the step)", async () => {
    const { serverPercent } = await import("@/lib/video-editor/new-video");
    // 12+ min in the speech step, no progress: the old bar — 25 %, standing
    expect(serverPercent("speech", "основное видео", 720)).toBe(25);
    const moving = [0.1, 0.4, 0.7, 0.95].map((p) => serverPercent("speech", "основное видео · 40%", 720, p));
    expect(moving).toEqual([...moving].sort((a, b) => a - b));
    expect(new Set(moving).size).toBe(4);
    expect(moving[3]).toBeGreaterThan(30);
    const st = readFileSync("src/app/(app)/content/video/start.tsx", "utf8");
    expect(st).toMatch(/serverPercent\(st\.stage, st\.note, inStage, st\.progress, capOnly\)/u);
    const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    expect(fm).toMatch(/onProgress: onSpeechProgress/u);
  });
});

describe("the Polar quick text fix on a long reel: pieces, all at once, one time limit", () => {
  it("fixChunks: ~150 words a piece, at most 8, cut at the longest pauses", async () => {
    const { fixChunks } = await import("@/lib/video-editor/speech-fix");
    const words = talk().map((w, i) => ({ ...w, id: i, raw: w.text }));
    // a clear pause after word 149
    for (let i = 150; i < words.length; i++) { words[i].start += 1.5; words[i].end += 1.5; }
    const parts = fixChunks(words);
    expect(parts.length).toBe(4);
    expect(parts.flat().length).toBe(600);
    expect(parts[0].length).toBe(150);
    expect(fixChunks(talk(2400)).length).toBe(8);
  });

  it("600 words: 4 calls started together; an AI that never answers costs 20 s in all (not 4 × 20), the heard words stay", async () => {
    vi.useFakeTimers();
    try {
      m.askJson.mockReset();
      m.askJson.mockImplementation(() => new Promise(() => undefined));
      const { fixSpeechText, FAST_FIX } = await import("@/lib/video-editor/speech-fix");
      const words = talk().map((w, i) => ({ ...w, id: i, raw: w.text }));
      const lines: string[] = [];
      let done = false;
      const p = fixSpeechText(words, { business: "polar", userId: null, entity: { type: "material", id: "m" }, fast: true, speechLanguage: "lv", log: (l) => lines.push(l) }).then((r) => { done = true; return r; });
      await vi.advanceTimersByTimeAsync(10);
      expect(m.askJson).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(FAST_FIX.timeoutMs + 10);
      expect(done).toBe(true);
      const r = await p;
      expect(r.outcome).toBe("timeout");
      expect(r.words.map((w) => w.text)).toEqual(words.map((w) => w.text));
      expect(lines.join("\n")).toMatch(/600 words in 4 parts at once/u);
    } finally { vi.useRealTimers(); }
  });
});

describe("recognition at upload, in the background (DB)", () => {
  let dbm: typeof import("@/lib/db");
  let tr: typeof import("@/lib/pool/transcribe");
  let sp: typeof import("@/lib/video-editor/speech-store");
  beforeAll(async () => { useTestEnv(); dbm = await import("@/lib/db"); tr = await import("@/lib/pool/transcribe"); sp = await import("@/lib/video-editor/speech-store"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => {
    await resetDb();
    m.whisperRaw.mockReset(); m.enqueue.mockReset(); m.sound.mockReset();
    m.slot.mockImplementation((await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local")).withWhisperSlot);
    m.enqueue.mockResolvedValue("job-id");
  });
  async function polarVideo(sec = DURATION) {
    const { db, schema } = dbm;
    const [a] = await db().insert(schema.assets).values({ kind: "video", storageKey: `pool/x/${Math.random()}`, mime: "video/mp4", durationSec: sec } as never).returning();
    const [mt] = await db().insert(schema.materialItems).values({ kind: "video", assetId: a.id, business: "polar" } as never).returning();
    return { assetId: a.id as string, materialId: mt.id as string };
  }

  it("an uploaded Polar video (the upload calls queueMaterialTranscription) goes to the speech queue; the job recognises 4:19 with a length-scaled limit and stores the words", async () => {
    expect(readFileSync("src/lib/pool/upload.ts", "utf8")).toMatch(/queueMaterialTranscription\(\[res\.materialId\], meta\.business\)/u);
    const v = await polarVideo();
    expect(await tr.queueMaterialTranscription([v.materialId], "polar")).toBe(1);
    expect(m.enqueue).toHaveBeenCalledWith("transcribe-asset", { assetId: v.assetId }, expect.objectContaining({ singletonKey: `transcribe:${v.assetId}` }));
    m.sound.mockResolvedValue(new Float32Array(Math.round(16_000 * DURATION)));
    m.whisperRaw.mockResolvedValue({ words: talk(), language: "lv" });
    expect(await tr.transcribeMaterialAudio(v.assetId)).toBe("transcribed");
    const { whisperTimeoutMs } = await import("@/lib/video-editor/whisper-timeout");
    expect(m.whisperRaw.mock.calls[0][3]).toMatchObject({ timeoutMs: whisperTimeoutMs(DURATION) });
    expect((await sp.storedSpeech([v.assetId], "lv")).get(v.assetId)?.words.length).toBe(600);
  });

  it("a 10-min video is taken by the queue too (no length cap), with its own limit", async () => {
    const v = await polarVideo(600);
    m.sound.mockResolvedValue(new Float32Array(16_000 * 600));
    m.whisperRaw.mockResolvedValue({ words: talk(), language: "lv" });
    expect(await tr.transcribeMaterialAudio(v.assetId)).toBe("transcribed");
    expect(m.whisperRaw.mock.calls[0][3]).toMatchObject({ timeoutMs: 1_560_000 });
  });

  it("the build then uses the stored words: no whisper at all («stored words»)", async () => {
    const v = await polarVideo();
    await sp.saveSpeech(v.assetId, "lv", talk());
    const { recogniseMainOnServer } = await import("@/lib/video-editor/main-speech");
    const lines: string[] = [];
    const was = process.env.MONTAGE_CLOUD_ASR_POLAR; process.env.MONTAGE_CLOUD_ASR_POLAR = "0"; // whisper-only server: the stored words are reused
    const r = await recogniseMainOnServer({ pcm: new Float32Array(16_000 * 5), assetId: v.assetId, materialId: v.materialId }, { business: "polar", language: "lv", userId: null, log: (l) => lines.push(l) }).finally(() => { if (was === undefined) delete process.env.MONTAGE_CLOUD_ASR_POLAR; else process.env.MONTAGE_CLOUD_ASR_POLAR = was; });
    expect(r.via).toBe("stored");
    expect(m.whisperRaw).not.toHaveBeenCalled();
    expect(lines.join("\n")).toMatch(/stored words 600/u);
  });

  it("words stored by the queue while the build waited for the slot: taken inside the slot, no second run", async () => {
    process.env.WHISPER_NO_DB_LOCK = "1";
    try {
      const v = await polarVideo();
      const { serverSpeechDeps, STORED_MEANWHILE } = await import("@/lib/video-editor/main-speech");
      // the build checked before (nothing yet); the background finishes now
      await sp.saveSpeech(v.assetId, "lv", talk(40));
      const lines: string[] = [];
      const pcm = new Float32Array(16_000 * 20);
      const r = await serverSpeechDeps.run("whisper", { pcm, wav: Buffer.alloc(0), language: "lv", business: "polar", materialId: v.materialId, userId: null, holes: null, log: (l) => lines.push(l), assetId: v.assetId });
      expect(r.name).toBe(STORED_MEANWHILE);
      expect(r.words.length).toBe(40);
      expect(m.whisperRaw).not.toHaveBeenCalled();
    } finally { delete process.env.WHISPER_NO_DB_LOCK; }
  });

  it("12.12 takeover: the build goes on from the pieces the background queue decoded before it was stopped (no restart), within ≈ real time, storing each piece", async () => {
    process.env.WHISPER_NO_DB_LOCK = "1";
    try {
      const v = await polarVideo();
      // the background queue decoded the first 120 s before the person's build stopped it
      await sp.savePartialSpeech(v.assetId, "lv", 120, talk(200).slice(0, 90));
      expect(await sp.hasSpeech(v.assetId, "lv")).toBe(false); // a partial result is never taken as the words
      const { serverSpeechDeps } = await import("@/lib/video-editor/main-speech");
      const { interactiveBudgetMs } = await import("@/lib/video-editor/whisper-plan");
      m.whisperRaw.mockImplementation(async (_pcm: Float32Array, _r: number, _l: string, o: { onPiece?: (u: number, w: unknown[]) => Promise<void>; resume?: { upTo: number; words: unknown[] } }) => {
        await o.onPiece?.(150, [...(o.resume?.words ?? []), { text: "jauns", start: 121, end: 121.4 }]);
        return { words: talk(), language: "lv", tiers: { best: 0, fast: 5, failed: 0 } };
      });
      const lines: string[] = [];
      const pcm = new Float32Array(Math.round(16_000 * DURATION));
      const r = await serverSpeechDeps.run("whisper", { pcm, wav: Buffer.alloc(0), language: "lv", business: "polar", materialId: v.materialId, userId: null, holes: null, log: (l) => lines.push(l), assetId: v.assetId });
      const o = m.whisperRaw.mock.calls[0][3];
      expect(o.resume).toMatchObject({ upTo: 120 });
      expect(o.resume.words.length).toBe(90);
      expect(o.budgetMs).toBe(interactiveBudgetMs(DURATION));
      expect((await sp.partialSpeech(v.assetId, "lv"))?.upTo).toBe(150);
      expect(r.words.length).toBe(600);
      expect(lines.join("\n")).toMatch(/taking over 90 words decoded before up to 120\.0 s/u);
      expect(lines.join("\n")).toMatch(/pieces: 0 turbo, 5 fast/u);
    } finally { delete process.env.WHISPER_NO_DB_LOCK; }
  });

  it("partial words never overwrite complete ones", async () => {
    const v = await polarVideo();
    await sp.saveSpeech(v.assetId, "lv", talk(50));
    await sp.savePartialSpeech(v.assetId, "lv", 30, talk(5));
    expect((await sp.storedSpeech([v.assetId], "lv")).get(v.assetId)?.words.length).toBe(50);
    expect(await sp.partialSpeech(v.assetId, "lv")).toBeNull();
  });

  it("the background queue: goes on from its own stored pieces, stores each piece, and stores the words INSIDE the slot (a waiting build finds them)", async () => {
    process.env.WHISPER_NO_DB_LOCK = "1";
    try {
      const v = await polarVideo();
      await sp.savePartialSpeech(v.assetId, "lv", 60, talk(100).slice(0, 40));
      m.sound.mockResolvedValue(new Float32Array(Math.round(16_000 * DURATION)));
      m.whisperRaw.mockImplementation(async (_p: Float32Array, _r: number, _l: string, o: { onPiece?: (u: number, w: unknown[]) => Promise<void> }) => {
        await o.onPiece?.(90, talk(100).slice(0, 60));
        expect((await sp.partialSpeech(v.assetId, "lv"))?.upTo).toBe(90);
        return { words: talk(), language: "lv" };
      });
      const real = (await vi.importActual<typeof import("@/lib/video-editor/whisper-local")>("@/lib/video-editor/whisper-local")).withWhisperSlot;
      let storedInSlot = false;
      m.slot.mockImplementation((prio: "montage" | "background", fn: (s: AbortSignal) => Promise<unknown>, o: unknown) => real(prio, async (sig) => {
        const out = await fn(sig);
        storedInSlot = await sp.hasSpeech(v.assetId, "lv");
        return out;
      }, o as never));
      expect(await tr.transcribeMaterialAudio(v.assetId)).toBe("transcribed");
      const o = m.whisperRaw.mock.calls[0][3];
      expect(o.resume).toMatchObject({ upTo: 60 });
      const { whisperTimeoutMs } = await import("@/lib/video-editor/whisper-timeout");
      expect(o.budgetMs).toBe(whisperTimeoutMs(DURATION));
      expect(storedInSlot).toBe(true);
    } finally { delete process.env.WHISPER_NO_DB_LOCK; }
  });

  it("the once-per-install originals check waits while a person's build runs (no Telegram re-download + hashing meanwhile)", async () => {
    const { yieldToInteractive } = await import("@/lib/pool/originals");
    let n = 0;
    const waited = await yieldToInteractive({ busy: async () => ++n < 4, pollMs: 5 });
    expect(n).toBe(4);
    expect(waited).toBeGreaterThanOrEqual(10);
    // never starved
    expect(await yieldToInteractive({ busy: async () => true, pollMs: 5, maxMs: 30 })).toBeLessThan(500);
    expect(readFileSync("src/lib/pool/originals.ts", "utf8")).toMatch(/checkPoolOriginals\(\{ log, yieldTo:/u);
  });
});
