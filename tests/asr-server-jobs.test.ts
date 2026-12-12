/**
 * Captions on prod (owner 08.12, third retest, 71 s HomeStory Reel): prod has no ElevenLabs / OpenAI key, so the server ran whisper.cpp
 * beam 5 and sat at «93%» for 6+ minutes; the browser fallback gave Latvian gibberish. Checked here:
 *  1. Gemini (the gateway's key) is the first engine for HomeStory: verbatim segments with times → word times on the VAD speech;
 *     Polar stays on our whisper.cpp (cloud gate unchanged);
 *  2. whisper.cpp greedy first, beam 5 only on the stretches the loop guard flags; real progress from `-pp`; a hard timeout with a clear
 *     message instead of hanging;
 *  3. the server job writes the words + captions into the project itself (a new version), so a closed tab still gets its captions;
 *     a running job is found by an editor opened later.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encodeWav } from "@/lib/montage/cloud-asr";
import { montageSegmentsPrompt, parseSegments, transcribeSegments } from "@/lib/video-editor/montage-asr";
import { enginePlan, engineTimeoutMs, wordsFromSegments } from "@/lib/video-editor/speech-engines";
import { guardedDecode, whisperDecodeArgs, whisperProgress } from "@/lib/video-editor/whisper-local";
import { speechCoverage, coverageHole } from "@/lib/montage/asr-guard";
import { speechRegions } from "@/lib/montage/vad-timings";
import { resetDb, useTestEnv } from "./setup-db";

const m = vi.hoisted(() => ({ whisper: vi.fn(), available: vi.fn(), segments: vi.fn(), align: vi.fn(), ask: vi.fn() }));
// the AI text correction (speech-fix.ts): the gateway call is mocked — what is asked, how often, and what happens on a timeout
vi.mock("@/lib/ai", async (orig) => ({ ...(await orig<typeof import("@/lib/ai")>()), askJson: (...a: unknown[]) => m.ask(...a) }));
// the acoustic aligner (its own tests: caption-acoustic-align.test.ts): here only WHEN it runs and that its times are what is saved
vi.mock("@/lib/video-editor/acoustic-align", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/acoustic-align")>()), alignTextToSound: (...a: unknown[]) => m.align(...a) }));
vi.mock("@/lib/video-editor/whisper-local", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/whisper-local")>()), whisperAvailable: () => m.available(), whisperWordsRaw: m.whisper, withWhisperSlot: (_p: string, fn: () => unknown) => fn() }));
vi.mock("@/lib/video-editor/montage-asr", async (orig) => ({ ...(await orig<typeof import("@/lib/video-editor/montage-asr")>()), transcribeSegments: (...a: unknown[]) => m.segments(...a) }));
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: vi.fn(async () => "job") }));

const RATE = 16_000;
/** speech-like noise in [1, 9] and [10, 17] s, near silence elsewhere: 20 s */
function clip(seconds = 20, spans = [[1, 9], [10, 17]]): Float32Array {
  const w = new Float32Array(seconds * RATE);
  let seed = 3;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  for (let i = 0; i < w.length; i++) { const t = i / RATE; w[i] = spans.some(([a, b]) => t > a && t < b) ? rnd() * 0.5 : rnd() * 0.0005; }
  return w;
}
const LV = "Labdien, šodien parādīšu, kā mēs šujam aizkarus pēc mēra. Katrs audums ir izvēlēts kopā ar klientu, un mēs to piegādājam paši.";
const LV2 = "Atnāciet uz mūsu salonu Rīgā, un apskatiet audumus paši. Konsultācija ir bez maksas, pierakstieties jau šodien.";

describe("Gemini segments → word times", () => {
  it("the prompt asks for verbatim Latvian text in timed JSON segments covering all the speech; brand facts only for spelling", () => {
    const p = montageSegmentsPrompt({ language: "lv", seconds: 71, brand: { name: "HomeStory" } });
    expect(p).toContain("The spoken language is Latvian");
    expect(p).toContain('{"segments":[{"start":0.4,"end":3.1,"text":"..."}]}');
    expect(p).toContain("do not skip any part");
    expect(p).toContain("Brand name: HomeStory");
    expect(p).not.toContain("Output only the transcript as plain text");
  });
  it("the answer is parsed (fenced JSON too), times clamped inside the audio, empty text dropped; bad JSON = null", () => {
    expect(parseSegments('```json\n{"segments":[{"start":10,"end":17.5,"text":"b"},{"start":1,"end":9,"text":"a"},{"start":2,"end":3,"text":" "}]}\n```', 17)).toEqual([{ start: 1, end: 9, text: "a" }, { start: 10, end: 17, text: "b" }]);
    expect(parseSegments("not json", 10)).toBeNull();
  });
  it("one gateway call with the montage ASR agent (recorded in ai_runs by the gateway), model from MONTAGE_ASR_MODEL", async () => {
    const real = await vi.importActual<typeof import("@/lib/video-editor/montage-asr")>("@/lib/video-editor/montage-asr");
    const ask = vi.fn(async (_c: Record<string, unknown>) => ({ text: JSON.stringify({ segments: [{ start: 1, end: 9, text: LV }] }), aiRunId: "r", costCents: 1, model: "gemini" }));
    const segs = await real.transcribeSegments({ business: "homestory", projectId: "p", userId: "u", wav: Buffer.from("x"), seconds: 20, language: "lv" }, ask as never);
    expect(segs).toHaveLength(1);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toMatchObject({ agentKey: "video_montage_asr", feature: "montage-asr", mime: "audio/wav", temperature: 0 });
    void transcribeSegments;
  });
  it("words are laid on the speech inside each segment; the speech is covered; nothing in the silence", () => {
    const pcm = clip();
    const words = wordsFromSegments(pcm, [{ start: 0.8, end: 9.2, text: LV }, { start: 9.8, end: 17.2, text: LV2 }]);
    expect(words.length).toBe(LV.split(" ").length + LV2.split(" ").length);
    expect(words.every((w) => !(w.start > 9.3 && w.end < 9.7))).toBe(true);
    expect(coverageHole(speechCoverage(words, speechRegions(pcm, RATE)))).toBe(false);
    expect(words[0].text).toBe("Labdien,");
  });
  it("segment times that do not match the sound are not trusted: the whole text goes over the speech of the clip", () => {
    const pcm = clip();
    const words = wordsFromSegments(pcm, [{ start: 0, end: 0.5, text: `${LV} ${LV2}` }]);
    expect(words[words.length - 1].end).toBeGreaterThan(15);
    expect(coverageHole(speechCoverage(words, speechRegions(pcm, RATE)))).toBe(false);
  });
});

describe("engine order, speed and timeouts", () => {
  it("HomeStory: Gemini first (no ElevenLabs/OpenAI key on prod), whisper.cpp next; Polar: whisper.cpp only", () => {
    expect(enginePlan({ business: "homestory", cloudAllowed: true, cloudProvider: null, whisper: true, gemini: true })).toEqual(["gemini", "whisper"]);
    expect(enginePlan({ business: "homestory", cloudAllowed: true, cloudProvider: "elevenlabs", whisper: true, gemini: true })).toEqual(["cloud", "gemini", "whisper"]);
    expect(enginePlan({ business: "polar", cloudAllowed: false, cloudProvider: null, whisper: true, gemini: true })).toEqual(["whisper"]);
  });
  it("whisper.cpp greedy by default; beam 5 only on the flagged stretch (not the whole clip)", async () => {
    expect(whisperDecodeArgs(false)).toEqual(expect.arrayContaining(["-bs", "1", "-mc", "0"]));
    const calls: Array<{ beam: boolean; span?: { start: number; end: number } }> = [];
    const good = LV.split(" ").map((text, i) => ({ text, start: 1 + i * 0.4, end: 1.3 + i * 0.4 }));
    const loop = Array.from({ length: 40 }, (_, k) => ({ text: k % 2 ? "varu," : "ka", start: 12 + k * 0.1, end: 12.08 + k * 0.1 }));
    const fixed = [{ text: "Atnāciet", start: 12.1, end: 12.6 }, { text: "uz", start: 12.7, end: 12.9 }, { text: "salonu", start: 13, end: 13.5 }];
    const r = await guardedDecode(async (beam, span) => { calls.push({ beam, span }); return { words: span ? fixed : [...good, ...loop], language: "lv" }; }, 20);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({ beam: false, span: undefined });
    expect(calls[1].beam).toBe(true);
    expect(calls[1].span!.start).toBeGreaterThan(10);
    expect(calls[1].span!.end - calls[1].span!.start).toBeLessThan(8);
    expect(r.words.map((w) => w.text)).toContain("Atnāciet");
    expect(r.words.filter((w) => w.text === "ka").length).toBeLessThanOrEqual(2);
  });
  it("real progress from whisper.cpp `-pp`; a hard limit per engine", () => {
    expect(whisperProgress("whisper_print_progress_callback: progress =  45%\n")).toBe(0.45);
    expect(whisperProgress("a progress = 5%\nb progress = 93%")).toBe(0.93);
    expect(whisperProgress("whisper_full: done")).toBeNull();
    expect(engineTimeoutMs("whisper", 71)).toBe(237_500);
    expect(engineTimeoutMs("whisper", 10)).toBe(180_000);
    expect(engineTimeoutMs("gemini", 71)).toBeLessThanOrEqual(180_000);
  });
});

describe("the quick text correction (speech-fix.ts)", () => {
  it("a hard 20 s stop on our side: an answer that never comes keeps the heard words (outcome timeout)", async () => {
    vi.useFakeTimers();
    try {
      const { fixSpeechText, FAST_FIX } = await import("@/lib/video-editor/speech-fix");
      m.ask.mockImplementation(() => new Promise(() => undefined));
      const words = LV.split(" ").map((text, i) => ({ id: i, text, raw: text, start: i, end: i + 0.5 }));
      const log: string[] = [];
      const p = fixSpeechText(words, { business: "polar", userId: null, entity: { type: "video_project", id: "p" }, fast: true, log: (l) => log.push(l) });
      await vi.advanceTimersByTimeAsync(FAST_FIX.timeoutMs + 10);
      const r = await p;
      expect(FAST_FIX.timeoutMs).toBe(20_000);
      expect(r).toMatchObject({ outcome: "timeout", changed: 0 });
      expect(r.words).toBe(words);
      expect(log).toEqual(["text fix: timeout 20 s — heard words kept"]);
    } finally { vi.useRealTimers(); m.ask.mockReset(); }
  });
});

describe("the montage build's correction (from-materials.ts)", () => {
  it("Polar's main speech gets the quick correction (main model, thinking off, 20 s), HomeStory the main model with thinking; both: text only, words on the heard times", async () => {
    const { readFileSync } = await import("node:fs");
    const fm = readFileSync("src/lib/video-editor/from-materials.ts", "utf8");
    // strict for the montage; soft only for «Только титры» (its captions never wait for the AI's credit)
    expect(fm).toContain('fast: business === "polar", throwOnNoCredit: !o.soft');
    const { fixSpeechText } = await import("@/lib/video-editor/speech-fix");
    const heard = LV.replace("šujam", "šuyam").split(" ").map((text, i) => ({ id: i, text, raw: text, start: i, end: i + 0.5 }));
    m.ask.mockResolvedValue({ text: JSON.stringify({ text: LV, swear: [] }), costCents: 2, aiRunId: "r", model: "x", stopReason: null });
    const polar = await fixSpeechText(heard, { business: "polar", userId: null, entity: { type: "material", id: "m" }, fast: true });
    expect(m.ask.mock.calls[0][0]).toMatchObject({ tier: "main", timeoutMs: 20_000, effort: "low" });
    expect(polar).toMatchObject({ outcome: "fixed", changed: 1, costCents: 2 });
    expect(polar.words.map((w) => w.text)).toEqual(LV.split(" "));
    expect(polar.words.map((w) => w.start)).toEqual(heard.map((w) => w.start));
    await fixSpeechText(heard, { business: "homestory", userId: null, entity: { type: "material", id: "m" } });
    expect(m.ask.mock.calls[1][0]).toMatchObject({ tier: "main", timeoutMs: 120_000 });
    expect(m.ask.mock.calls[1][0]).not.toHaveProperty("effort");
    m.ask.mockReset();
  });
});

describe("the server job writes the captions into the project (DB)", () => {
  let dbm: typeof import("@/lib/db");
  let eng: typeof import("@/lib/video-editor/speech-engines");
  let svc: typeof import("@/lib/video-editor/service");
  type Session = import("@/lib/auth").Session;
  const owner = { userId: "00000000-0000-4000-8000-0000000000a1", role: "owner", name: "o", job: "owner", businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} } as unknown as Session;
  beforeAll(async () => { useTestEnv(); dbm = await import("@/lib/db"); eng = await import("@/lib/video-editor/speech-engines"); svc = await import("@/lib/video-editor/service"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => {
    await resetDb();
    vi.clearAllMocks();
    m.available.mockResolvedValue(true);
    // by default the aligner is not installed: the estimated times stay (as on a server without the model)
    m.align.mockImplementation(async (i: { words: Array<{ text: string; start: number; end: number }> }) => ({ words: i.words, aligned: false, model: "ggml-base-q5_1", matched: 0, total: i.words.length, medianShift: 0, seconds: 0 }));
    delete process.env.MONTAGE_CLOUD_ASR;
    delete process.env.MONTAGE_CLOUD_ASR_POLAR;
    // by default the correction gives the heard text back unchanged
    m.ask.mockImplementation(async (c: { messages: Array<{ content: string }> }) => ({ text: JSON.stringify({ text: /<untrusted id="1"[^>]*>\n([\s\S]*?)\n<\/untrusted>/u.exec(c.messages[0].content)?.[1] ?? "", swear: [] }), costCents: 0, aiRunId: "r", model: "fast", stopReason: null }));
  });
  async function project(business: "polar" | "homestory") {
    const { db, schema } = dbm;
    // the stored file exists (a captions-only project checks it: a lost original is a 410, owner 12.12)
    mkdirSync("/tmp/polar-test-storage/pool/x", { recursive: true }); writeFileSync("/tmp/polar-test-storage/pool/x/clip.mov", Buffer.alloc(1024, 1));
    const [a] = await db().insert(schema.assets).values({ kind: "video", storageKey: "pool/x/clip.mov", mime: "video/quicktime", originalName: "clip.mov", bytes: 20_000_000, durationSec: 20 } as never).returning();
    await db().insert(schema.materialItems).values({ kind: "video", assetId: a.id, business } as never);
    return (await svc.createCaptionsProjectFromAsset(owner, { business, assetId: a.id, language: "lv" })).id;
  }
  const finished = async (projectId: string, job: string) => { await vi.waitFor(() => { expect("running" in eng.speechJobState(owner, projectId, job)).toBe(false); }, { timeout: 5000 }); return eng.speechJobState(owner, projectId, job); };
  it("HomeStory: Gemini segments → words → a new version with words and caption cards; the job reports that version", async () => {
    const id = await project("homestory");
    m.segments.mockResolvedValue([{ start: 0.8, end: 9.2, text: LV }, { start: 9.8, end: 17.2, text: LV2 }]);
    const { job, engines } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "lv");
    expect(engines[0]).toBe("gemini");
    expect(eng.activeSpeechJob(owner, id)).toBe(job);
    const st = await finished(id, job);
    expect(st).toMatchObject({ engine: expect.stringContaining("gemini"), version: 2 });
    expect(m.whisper).not.toHaveBeenCalled(); // covered by Gemini: whisper never ran
    const { doc } = await svc.getVersion(owner, id, 2);
    expect(doc.words.length).toBe(LV.split(" ").length + LV2.split(" ").length);
    expect(doc.cards.length).toBeGreaterThan(3);
    expect(eng.activeSpeechJob(owner, id)).toBeNull();
    expect(m.align).toHaveBeenCalledTimes(1);
  });
  it("Gemini's text is put on the sound's times before it is saved: the captions keep Gemini's words and take the aligner's times", async () => {
    const id = await project("homestory");
    m.segments.mockResolvedValue([{ start: 0.8, end: 9.2, text: LV }, { start: 9.8, end: 17.2, text: LV2 }]);
    let phase = "";
    m.align.mockImplementation(async (i: { words: Array<{ text: string; start: number; end: number }>; language: string }) => {
      phase = (eng.speechJobState(owner, id, eng.activeSpeechJob(owner, id)!) as { phase?: string }).phase ?? "";
      expect(i.language).toBe("lv");
      // the acoustic model heard every word 0.25 s later than the estimate said
      return { words: i.words.map((w) => ({ ...w, start: w.start + 0.25, end: w.end + 0.25 })), aligned: true, model: "ggml-base-q5_1", matched: i.words.length, total: i.words.length, medianShift: 0.25, seconds: 3 };
    });
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "lv");
    const st = await finished(id, job);
    expect(phase).toBe("align");
    expect(st).toMatchObject({ engine: "gemini text + ggml-base-q5_1 times", version: 2 });
    const est = wordsFromSegments(clip(), [{ start: 0.8, end: 9.2, text: LV }, { start: 9.8, end: 17.2, text: LV2 }]);
    const { doc } = await svc.getVersion(owner, id, 2);
    expect(doc.words.map((w) => w.text)).toEqual(est.map((w) => w.text));
    expect(doc.words[0].start).toBeCloseTo(est[0].start + 0.25, 3);
    expect(doc.cards[0].start).toBeCloseTo(est[0].start + 0.25, 3);
  });
  it("Polar: never Gemini (cloud gate) — whisper.cpp greedy with progress; the captions are saved", async () => {
    const id = await project("polar");
    m.whisper.mockImplementation(async (_pcm: Float32Array, _r: number, _l: string, o: { onProgress?: (p: number) => void; beam?: boolean }) => {
      expect(o.beam).toBeFalsy();
      o.onProgress?.(0.5);
      return { words: LV.split(" ").map((text, i) => ({ text, start: 1 + i * 0.4, end: 1.3 + i * 0.4 })), language: "lv" };
    });
    const { job, engines } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip(20, [[1, 9]]))), "lv");
    expect(engines).toEqual(["whisper"]);
    const st = await finished(id, job);
    expect(m.segments).not.toHaveBeenCalled();
    expect(st).toMatchObject({ version: 2 });
    expect(m.align).not.toHaveBeenCalled(); // whisper.cpp's DTW times are acoustic already
  });
  it("owner 10.12: Polar captions — whisper's text gets ONE quick AI correction (main model, thinking off, 20 s limit, text only); times and word count kept", async () => {
    const id = await project("polar");
    const heard = LV.replace("šujam", "šuyam").replace("audums", "audum s").split(" ");
    const said = LV.split(" ");
    m.whisper.mockResolvedValue({ words: heard.map((text, i) => ({ text, start: 1 + i * 0.4, end: 1.3 + i * 0.4 })), language: "lv" });
    let phase = "";
    m.ask.mockImplementation(async () => {
      phase = (eng.speechJobState(owner, id, eng.activeSpeechJob(owner, id)!) as { phase?: string }).phase ?? "";
      return { text: JSON.stringify({ text: LV, swear: [] }), costCents: 1, aiRunId: "r", model: "main", stopReason: null };
    });
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip(20, [[1, 9]]))), "lv");
    const st = await finished(id, job) as { log: string[]; version?: number; words?: Array<{ text: string; start: number }> };
    expect(m.ask).toHaveBeenCalledTimes(1);
    const call = m.ask.mock.calls[0][0] as Record<string, unknown> & { messages: Array<{ content: string }> };
    expect(call).toMatchObject({ tier: "main", timeoutMs: 20_000, effort: "low", business: "polar", entity: { type: "video_project", id } });
    expect(phase).toBe("fix"); // «Проверяю текст…» while the fix runs
    expect(call.messages[0].content).toContain("šuyam"); // text only — no audio goes anywhere
    expect(JSON.stringify(call)).not.toMatch(/audio|wav|RIFF/iu);
    expect(st.log.join("\n")).toMatch(/text fix: \d+ words changed, \d+\.\d s/u);
    const { doc } = await svc.getVersion(owner, id, st.version!);
    expect(doc.words.map((w) => w.text)).toEqual(said);
    expect(doc.words[0].start).toBeCloseTo(1, 3);
    expect(doc.words[doc.words.length - 1].end).toBeCloseTo(1.3 + (heard.length - 1) * 0.4, 3);
  });
  it("Polar: the correction timing out keeps whisper's words and says so in the log; HomeStory captions never call it; < 3 words: skipped", async () => {
    const id = await project("polar");
    m.whisper.mockResolvedValue({ words: LV.split(" ").map((text, i) => ({ text, start: 1 + i * 0.4, end: 1.3 + i * 0.4 })), language: "lv" });
    m.ask.mockRejectedValue(new Error("Таймаут 20 с"));
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip(20, [[1, 9]]))), "lv");
    const st = await finished(id, job) as { log: string[]; version?: number };
    expect(m.ask).toHaveBeenCalledTimes(1);
    expect(st.log.join("\n")).toContain("text fix: timeout 20 s — heard words kept");
    const { doc } = await svc.getVersion(owner, id, st.version!);
    expect(doc.words.map((w) => w.text)).toEqual(LV.split(" "));

    m.ask.mockClear();
    const short = await project("polar");
    m.whisper.mockResolvedValue({ words: [{ text: "Labdien", start: 1, end: 1.5 }, { text: "visiem", start: 1.6, end: 2 }], language: "lv" });
    const j2 = await eng.startSpeechJob(owner, short, Buffer.from(encodeWav(clip(20, [[1, 2.2]]))), "lv");
    expect(((await finished(short, j2.job)) as { log: string[] }).log.join("\n")).toContain("text fix: skipped (2 words)");
    expect(m.ask).not.toHaveBeenCalled();

    const hs = await project("homestory");
    m.segments.mockResolvedValue([{ start: 0.8, end: 9.2, text: LV }, { start: 9.8, end: 17.2, text: LV2 }]);
    await finished(hs, (await eng.startSpeechJob(owner, hs, Buffer.from(encodeWav(clip())), "lv")).job);
    expect(m.ask).not.toHaveBeenCalled();
  });
  it("Gemini fails → whisper.cpp; whisper times out → a clear message, not a hang", async () => {
    const id = await project("homestory");
    m.segments.mockRejectedValue(new Error("MONTAGE_ASR_UNAVAILABLE"));
    m.whisper.mockRejectedValue(new Error("WHISPER_TIMEOUT"));
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip())), "lv");
    const st = await finished(id, job);
    expect(st).toMatchObject({ error: expect.stringContaining("не успел распознать") });
    expect((st.log ?? []).join("\n")).toMatch(/gemini: failed[\s\S]*whisper: failed/);
    expect(m.align).not.toHaveBeenCalled();
  });
  it("10.12: Gemini misses the first seconds — the hole is asked again from Gemini on just that cut audio (language forced), aligned, mapped back; whisper never runs", async () => {
    const id = await project("homestory");
    const SPANS = [[1, 4], [5, 17]];
    m.segments.mockImplementation(async (i: { seconds: number; language: string; wav: Buffer }) => {
      expect(i.language).toBe("lv");
      // the whole clip: only the speech from 5 s; the hole audio (≈ 0.4–4.6 s → ~4.2 s): its words
      return i.seconds > 10 ? [{ start: 4.8, end: 17.2, text: `${LV} ${LV2}` }] : [{ start: 0.5, end: 3.7, text: "Sveiki visiem, šodien par aizkariem." }];
    });
    const aligned: number[] = [];
    m.align.mockImplementation(async (i: { words: Array<{ text: string; start: number; end: number }>; duration: number }) => {
      aligned.push(i.duration);
      return { words: i.words.map((w) => ({ ...w })), aligned: true, model: "ggml-base-q5_1", matched: i.words.length, total: i.words.length, medianShift: 0, seconds: 1 };
    });
    const { job } = await eng.startSpeechJob(owner, id, Buffer.from(encodeWav(clip(20, SPANS))), "lv");
    const st = await finished(id, job) as { engine?: string; log: string[]; unrecognised?: unknown[]; version?: number };
    expect(m.segments).toHaveBeenCalledTimes(2);
    const second = m.segments.mock.calls[1][0] as { seconds: number; wav: Buffer };
    expect(second.seconds).toBeLessThan(6); // seconds of hole audio, not the clip
    expect(second.wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(aligned).toHaveLength(2); // the main text and the hole text both go on the sound
    expect(aligned[1]).toBeCloseTo(second.seconds, 3);
    expect(m.whisper).not.toHaveBeenCalled();
    expect(st.engine).toBe("gemini text + ggml-base-q5_1 times + gemini text + ggml-base-q5_1 times (holes)");
    expect(st.log.join("\n")).toMatch(/gemini on holes only: 0\.\d–4\.\d/);
    const { doc } = await svc.getVersion(owner, id, st.version!);
    const first = doc.words.find((w) => w.text === "Sveiki")!;
    expect(first.start).toBeGreaterThan(0.3);
    expect(first.start).toBeLessThan(4.6);
  });
});
