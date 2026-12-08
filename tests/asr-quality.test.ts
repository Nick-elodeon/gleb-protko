/**
 * Recognition quality (owner 08.12): an 18 s Latvian HomeStory clip («Только титры») came back from the browser's Whisper as
 * «Viena, ka visu videokonsultātās, ka varu, ka varu,» and then «ka varu,» ~100 times, dozens stacked at 18.4 s — 109 captions.
 * Checked here at the root:
 *  - the loop guard on ANY words source (browser, whisper.cpp, stored asset_speech, cloud): the exact loop shape is dropped, the span is
 *    reported «не распознано», ordinary speech and a real double repetition stay untouched;
 *  - the browser decodes only speech stretches (VAD), each window alone, with the temperature fallback when the guard rejects a window;
 *  - a rejected result is recognised again by our server (fresh, beam search) and fills the dropped stretch;
 *  - whisper.cpp flags: no conditioning on previous text, fallback thresholds, no-speech threshold, beam for the retry;
 *  - stored words that are a loop are not reused (they are recognised again).
 * whisper.cpp is not installed in this sandbox (no /usr/local/bin/whisper-cli, no model): the real-clip quality run is the decode
 * stand-in below; the live server run is the coordinator's acceptance.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { compressionRatio, fillSpans, guardWords, transcriptionWindows } from "@/lib/montage/asr-guard";
import { groupWords } from "@/lib/montage/grouping";
import { obtainSpeechWords } from "@/lib/video-editor/speech-source";
import { transcribeBySpeech, FALLBACKS } from "@/lib/video-editor/client/asr";
import { guardedDecode, whisperDecodeArgs } from "@/lib/video-editor/whisper-local";
import { resetDb, useTestEnv } from "./setup-db";

type W = { text: string; start: number; end: number };
const DURATION = 18.5;
/** The exact shape the owner got: 6 real words, then «ka varu,» ×100 crowding the end, dozens stacked at 18.4 s. */
function ownerLoop(): W[] {
  const head = ["Viena,", "ka", "visu", "videokonsultātās,", "ka", "varu,", "ka", "varu,"].map((text, i) => ({ text, start: 0.4 + i * 0.45, end: 0.8 + i * 0.45 }));
  const loop: W[] = [];
  for (let k = 0; k < 100; k++) {
    const t = k < 40 ? 4.2 + k * 0.35 : 18.4; // a run of repeats across the clip, then the pile at 18.4 s
    loop.push({ text: "ka", start: t, end: k < 40 ? t + 0.15 : t }, { text: "varu,", start: k < 40 ? t + 0.15 : t, end: k < 40 ? t + 0.33 : t });
  }
  return [...head, ...loop];
}
const SPEECH: W[] = "Viena no lietām, ko es vienmēr saku klientiem, ir tāda, ka aizkari nav tikai dekors. Tie maina gaismu un to, kā istaba jūtas vakarā."
  .split(" ").map((text, i) => ({ text, start: 0.3 + i * 0.42, end: 0.65 + i * 0.42 }));
const STYLE_GROUP = { kind: "count", n: 3 } as const;

describe("loop guard", () => {
  it("the owner's loop: ~100 repeats and the 18.4 s pile are dropped, the span reported, a handful of captions instead of 109", () => {
    const words = ownerLoop();
    expect(words.length).toBeGreaterThan(200);
    const g = guardWords(words, { duration: DURATION });
    expect(g.significant).toBe(true);
    expect(g.words.length).toBeLessThanOrEqual(8);
    expect(g.words.map((w) => w.text).join(" ")).toMatch(/^Viena, ka visu videokonsultātās, ka varu,/);
    expect(g.spans.length).toBeGreaterThan(0);
    expect(g.spans.some((s) => s.end >= 18)).toBe(true);
    const cards = groupWords(g.words.map((w, i) => ({ ...w, id: i })), STYLE_GROUP as never);
    expect(cards.length).toBeLessThan(6);
    expect(compressionRatio(words.map((w) => w.text).join(" "))).toBeGreaterThan(2.4);
  });
  it("ordinary speech passes untouched; a real double «ka varu, ka varu» stays", () => {
    const g = guardWords(SPEECH, { duration: 20 });
    expect(g).toMatchObject({ dropped: 0, significant: false, spans: [] });
    expect(compressionRatio(SPEECH.map((w) => w.text).join(" "))).toBeLessThan(2);
    const twice = [{ text: "ka", start: 1, end: 1.2 }, { text: "varu,", start: 1.2, end: 1.5 }, { text: "ka", start: 1.6, end: 1.8 }, { text: "varu,", start: 1.8, end: 2.1 }, { text: "jā", start: 2.3, end: 2.5 }];
    expect(guardWords(twice, { duration: 5 }).dropped).toBe(0);
  });
  it("words past the end of the audio are dropped; stacked zero-length words go; times clamped", () => {
    const g = guardWords([...SPEECH.slice(0, 5), { text: "beigas", start: 30, end: 31 }, { text: "x", start: 2.9, end: 9 }], { duration: 3 });
    expect(g.words.find((w) => w.text === "beigas")).toBeUndefined();
    expect(Math.max(...g.words.map((w) => w.end))).toBeLessThanOrEqual(3);
    const stack = [0, 1, 2, 3, 4].map((i) => ({ text: `w${i}`, start: 5, end: 5 }));
    expect(guardWords([...SPEECH.slice(0, 6), ...stack], { duration: 10 }).dropped).toBe(4);
  });
  it("the dropped stretch is filled from a second recognition", () => {
    const g = guardWords(ownerLoop(), { duration: DURATION });
    const server = SPEECH.map((w) => ({ ...w, start: w.start + 4, end: w.end + 4 })).filter((w) => w.end < DURATION);
    const out = fillSpans(g.words, g.spans, server);
    expect(out.length).toBeGreaterThan(g.words.length);
    expect(guardWords(out, { duration: DURATION }).significant).toBe(false);
  });
});

describe("browser: VAD windows, each alone, temperature fallback", () => {
  const RATE = 16_000;
  /** 18.5 s: speech-like noise 0.3–8 s and 9–17.6 s, silence elsewhere (the tail that used to loop) */
  function wave(): Float32Array {
    const w = new Float32Array(Math.round(DURATION * RATE));
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
    for (let i = 0; i < w.length; i++) { const t = i / RATE; w[i] = (t > 0.3 && t < 8) || (t > 9 && t < 17.6) ? rnd() * 0.5 : rnd() * 0.0005; }
    return w;
  }
  it("windows cover only the speech; silence and the padded tail are never decoded", () => {
    const wins = transcriptionWindows([{ start: 0.3, end: 8 }, { start: 9, end: 17.6 }], DURATION);
    expect(wins).toHaveLength(2);
    expect(wins.every((x) => x.end - x.start <= 28.6)).toBe(true);
    expect(transcriptionWindows([{ start: 0, end: 70 }], 70).every((x) => x.end - x.start <= 28.6)).toBe(true);
  });
  it("a window that loops is decoded again (sampling, no repeated 3-gram) and the clean try is kept; times offset into the clip", async () => {
    const calls: Array<{ len: number; opts: object }> = [];
    const decode = async (win: Float32Array, opts: object) => {
      calls.push({ len: win.length / RATE, opts });
      const loop = Object.keys(opts).length === 0 && calls.filter((c) => Object.keys(c.opts).length === 0).length === 2; // the 2nd window loops on greedy
      if (loop) return Array.from({ length: 60 }, (_, k) => ({ text: k % 2 ? "varu," : "ka", start: 7.5, end: 7.5 }));
      return [{ text: "Labdien", start: 0.3, end: 0.8 }, { text: "visiem", start: 0.9, end: 1.4 }];
    };
    const progress: number[] = [];
    const words = await transcribeBySpeech(wave(), decode, (p) => progress.push(p));
    expect(calls.length).toBe(3); // window 1 greedy; window 2 greedy (loop) → fallback
    expect(calls[2].opts).toEqual(FALLBACKS[1]);
    expect(words).toHaveLength(4);
    expect(words[2].start).toBeGreaterThan(8.5);
    expect(words.every((w) => w.end <= DURATION)).toBe(true);
    expect(progress.at(-1)).toBe(1);
  });
  it("pure silence: nothing is decoded, no words (no hallucination from silence)", async () => {
    const decode = vi.fn(async () => [{ text: "Paldies", start: 0, end: 1 }]);
    expect(await transcribeBySpeech(new Float32Array(RATE * 5), decode, () => undefined)).toEqual([]);
    expect(decode).not.toHaveBeenCalled();
  });
});

describe("every source passes the guard", () => {
  const t = { deviceError: () => "device", serverError: () => "server" };
  it("a stored loop is rejected → our server's words are used; the browser is never asked", async () => {
    const device = vi.fn(async () => ({ words: ownerLoop() }));
    const out = await obtainSpeechWords({ ...t, stored: async () => ({ words: ownerLoop() }), server: async () => ({ words: SPEECH, engine: "whisper.cpp" }), device, duration: DURATION });
    expect(device).not.toHaveBeenCalled();
    expect(out.kind).toBe("words");
    if (out.kind === "words") { expect(out.via).toBe("server"); expect(out.words.length).toBeGreaterThan(10); expect(guardWords(out.words).significant).toBe(false); }
  });
  it("no server copy: the loop is still dropped and the stretch reported «не распознано»; all-loop is a clear failure", async () => {
    const out = await obtainSpeechWords({ ...t, device: async () => ({ words: ownerLoop() }), duration: DURATION });
    expect(out.kind).toBe("words");
    if (out.kind === "words") { expect(out.words.length).toBeLessThanOrEqual(8); expect(out.unrecognised?.length).toBeGreaterThan(0); }
    const allLoop = Array.from({ length: 40 }, (_, k) => ({ text: k % 2 ? "varu," : "ka", start: 1 + k * 0.1, end: 1.1 + k * 0.1 }));
    const bad = await obtainSpeechWords({ ...t, device: async () => ({ words: allLoop }), duration: 10, loopError: "LOOP!" });
    expect(bad.kind === "words" ? bad.words.length : 0).toBeLessThanOrEqual(2);
  });
  it("stored server words pass the guard too (a stored loop is not reused as is)", async () => {
    const out = await obtainSpeechWords({ ...t, stored: async () => ({ words: ownerLoop() }), device: async () => ({ words: [] }), duration: DURATION });
    expect(out.kind === "words" ? out.words.length : 0).toBeLessThanOrEqual(8);
  });
});

describe("whisper.cpp: production decoding flags and the beam retry", () => {
  it("no conditioning on previous text, fallback thresholds, no-speech threshold; beam 5 for the retry", () => {
    const greedy = whisperDecodeArgs(false).join(" "), beam = whisperDecodeArgs(true).join(" ");
    expect(greedy).toContain("-mc 0");
    expect(greedy).toContain("-et 2.4");
    expect(greedy).toContain("-lpt -1.0");
    expect(greedy).toContain("-nth 0.6");
    expect(greedy).toContain("-bs 1");
    expect(beam).toContain("-bs 5");
    expect(greedy).not.toContain("-nf");
  });
  it("a loop from greedy decoding: only the flagged stretches are decoded again with beam search; nothing loops into storage", async () => {
    const decode = vi.fn(async (beam: boolean, _span?: { start: number; end: number }) => ({ words: beam ? SPEECH : ownerLoop(), language: "lv" }));
    const r = await guardedDecode(decode, DURATION);
    expect(decode.mock.calls[0][0]).toBe(false);
    expect(decode.mock.calls.slice(1).every((c) => c[0] === true && c[1])).toBe(true);
    expect(guardWords(r.words, { duration: DURATION }).significant).toBe(false);
    expect(r.words.filter((w) => w.text === "ka").length).toBeLessThanOrEqual(3);
    const still = await guardedDecode(async () => ({ words: ownerLoop(), language: "lv" }), DURATION);
    expect(still.words.length).toBeLessThanOrEqual(8);
    expect(still.unrecognised?.length).toBeGreaterThan(0);
  });
});

describe("stored asset_speech: a stored loop is not reused (DB)", () => {
  let dbm: typeof import("@/lib/db");
  let store: typeof import("@/lib/video-editor/speech-store");
  beforeAll(async () => { useTestEnv(); dbm = await import("@/lib/db"); store = await import("@/lib/video-editor/speech-store"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => { await resetDb(); });
  it("loop rows are skipped (hasSpeech false → recognised again); clean rows are reused", async () => {
    const { db, schema } = dbm;
    const [a] = await db().insert(schema.assets).values({ kind: "video", storageKey: "pool/x/a.mov", mime: "video/quicktime" } as never).returning();
    const [b] = await db().insert(schema.assets).values({ kind: "video", storageKey: "pool/x/b.mov", mime: "video/quicktime" } as never).returning();
    await store.saveSpeech(a.id, "lv", ownerLoop());
    await store.saveSpeech(b.id, "lv", SPEECH);
    const got = await store.storedSpeech([a.id, b.id], "lv");
    expect(got.has(a.id)).toBe(false);
    expect(got.get(b.id)?.words).toHaveLength(SPEECH.length);
    expect(await store.hasSpeech(a.id, "lv")).toBe(false);
  });
});
