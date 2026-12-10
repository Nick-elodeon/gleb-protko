/**
 * Speech by quality (owner 08.12, second retest on pool 9c18ba67…: the browser's greedy Whisper gave 4 garbled cards — «Vū, viena ir»,
 * «videokonsultāšī.», then NOTHING from ~3 s to 14 s, «Sročnau vizvēr,», «nusam ir!» — and no «не распознано» was shown).
 * Fixtures reproduce that shape. Checked:
 *  - coverage: speech the VAD hears without words is found («0:03–0:14») and never silently missing;
 *  - engine order: HomeStory cloud (word timestamps) → whisper.cpp beam 5; Polar whisper.cpp only; the browser only when the server cannot;
 *  - a hole left by one engine is filled by the next; what stays empty is reported;
 *  - the conservative VAD keeps a voice over music; the WAV the server takes; stt provider choice by key.
 */
import { describe, expect, it, vi } from "vitest";
import { coverageHole, speechCoverage, spansClock, transcriptionWindows } from "@/lib/montage/asr-guard";
import { speechRegions } from "@/lib/montage/vad-timings";
import { encodeWav } from "@/lib/montage/cloud-asr";
import { obtainSpeechWords } from "@/lib/video-editor/speech-source";
import { enginePlan, recogniseByQuality, wavToFloat } from "@/lib/video-editor/speech-engines";

type W = { text: string; start: number; end: number };
const DURATION = 18.5;
/** the VAD speech of the clip: talking from 0.4 s to 17.8 s with two short breaths */
const REGIONS = [{ start: 0.4, end: 6.1 }, { start: 6.4, end: 12.2 }, { start: 12.5, end: 17.8 }];
/** the owner's second result: 2 cards at the start, nothing 3–14 s, 2 cards at the end */
const GAPPY: W[] = [
  { text: "Vū,", start: 0.5, end: 0.8 }, { text: "viena", start: 0.9, end: 1.3 }, { text: "ir", start: 1.4, end: 1.6 }, { text: "videokonsultāšī.", start: 2.3, end: 3.0 },
  { text: "Sročnau", start: 14.3, end: 14.8 }, { text: "vizvēr,", start: 14.9, end: 15.4 }, { text: "nusam", start: 15.8, end: 16.2 }, { text: "ir!", start: 16.3, end: 16.5 },
];
/** a full recognition: a word every 0.4 s through the speech */
const SYL = ["ka", "vi", "ze", "mo", "rū", "tes", "lā", "pi", "dor", "sne", "ga", "bu", "ķir", "šo", "ne", "jau", "tri", "vel"];
let seed = 11;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const word = () => Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => SYL[Math.floor(rnd() * SYL.length)]).join("");
const FULL: W[] = Array.from({ length: 42 }, (_, i) => ({ text: word(), start: 0.5 + i * 0.41, end: 0.8 + i * 0.41 })).filter((w) => w.end < 17.8);

describe("coverage check", () => {
  it("the owner's result: ~11 s of speech without words is found and shown as «0:03–0:14»", () => {
    const c = speechCoverage(GAPPY, REGIONS);
    expect(c.share).toBeLessThan(0.5);
    expect(coverageHole(c)).toBe(true);
    expect(c.uncovered.some((s) => s.start <= 3.5 && s.end >= 13.5)).toBe(true);
    expect(spansClock(c.uncovered)).toContain("0:03–0:14");
  });
  it("a full recognition covers the speech: no hole", () => {
    const c = speechCoverage(FULL, REGIONS);
    expect(c.share).toBeGreaterThan(0.9);
    expect(coverageHole(c)).toBe(false);
  });
});

describe("engine order by quality", () => {
  it("HomeStory: the cloud model with word timestamps first, whisper.cpp beam 5 next; Polar: whisper.cpp only", () => {
    expect(enginePlan({ business: "homestory", cloudAllowed: true, cloudProvider: "elevenlabs", whisper: true })).toEqual(["cloud", "whisper"]);
    expect(enginePlan({ business: "polar", cloudAllowed: false, cloudProvider: "elevenlabs", whisper: true })).toEqual(["whisper"]);
    expect(enginePlan({ business: "homestory", cloudAllowed: true, cloudProvider: null, whisper: true })).toEqual(["whisper"]);
    expect(enginePlan({ business: "polar", cloudAllowed: false, cloudProvider: null, whisper: false })).toEqual([]);
  });
  it("a hole left by the first engine is filled by the next; a covered result stops the chain", async () => {
    const run = vi.fn(async (e: "cloud" | "gemini" | "whisper") => (e === "cloud" ? { words: GAPPY, name: "elevenlabs" } : { words: FULL, name: "whisper.cpp" }));
    const log: string[] = [];
    const r = await recogniseByQuality({ engines: ["cloud", "whisper"], run, regions: REGIONS, duration: DURATION, log: (l) => log.push(l) });
    expect(run.mock.calls.map((c) => c[0])).toEqual(["cloud", "whisper"]);
    expect(coverageHole(speechCoverage(r.words, REGIONS))).toBe(false);
    expect(r.words.find((w) => w.text === "Vū,")).toBeDefined(); // the first engine's words stay where they were
    expect(r.engine).toBe("elevenlabs + whisper.cpp");
    expect(log.some((l) => l.includes("holes"))).toBe(true);
    const once = vi.fn(async () => ({ words: FULL, name: "elevenlabs" }));
    await recogniseByQuality({ engines: ["cloud", "whisper"], run: once, regions: REGIONS, duration: DURATION, log: () => undefined });
    expect(once).toHaveBeenCalledTimes(1);
  });
  it("an engine that fails is skipped (logged); what no engine heard is returned as unrecognised", async () => {
    const log: string[] = [];
    const r = await recogniseByQuality({ engines: ["cloud", "whisper"], run: async (e) => { if (e === "cloud") throw new Error("STT ElevenLabs 401"); return { words: GAPPY, name: "whisper.cpp" }; }, regions: REGIONS, duration: DURATION, log: (l) => log.push(l) });
    expect(log[0]).toContain("cloud: failed");
    expect(r.unrecognised.some((s) => s.start <= 3.5 && s.end >= 13.5)).toBe(true);
  });
});

describe("the editor's order: stored (Polar) → server → browser last; holes are reported", () => {
  const t = { deviceError: () => "device", serverError: () => "server" };
  it("server words are used; the browser is not asked", async () => {
    const device = vi.fn(async () => ({ words: GAPPY }));
    const out = await obtainSpeechWords({ ...t, regions: REGIONS, duration: DURATION, server: async () => ({ words: FULL, engine: "elevenlabs" }), device });
    expect(device).not.toHaveBeenCalled();
    expect(out).toMatchObject({ kind: "words", via: "server", engine: "elevenlabs" });
  });
  it("Polar stored words with a hole are not used as they are: the server recognises", async () => {
    const server = vi.fn(async () => ({ words: FULL }));
    const out = await obtainSpeechWords({ ...t, regions: REGIONS, duration: DURATION, stored: async () => ({ words: GAPPY }), server, device: async () => ({ words: [] }) });
    expect(server).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ kind: "words", via: "server" });
  });
  it("the server is unreachable → the browser; its hole is reported «не распознано», never silently missing", async () => {
    const lines: string[] = [];
    const out = await obtainSpeechWords({ ...t, regions: REGIONS, duration: DURATION, server: async () => { throw new Error("503"); }, device: async () => ({ words: GAPPY }), log: (l) => lines.push(l) });
    expect(out.kind).toBe("words");
    if (out.kind === "words") { expect(out.via).toBe("device"); expect(out.unrecognised?.some((s) => s.start <= 3.5 && s.end >= 13.5)).toBe(true); }
    expect(lines.some((l) => l.startsWith("server: unavailable"))).toBe(true);
    expect(lines.some((l) => l.includes("not recognised"))).toBe(true);
  });
  it("the server left a hole → the browser fills it; what both missed stays reported", async () => {
    const out = await obtainSpeechWords({ ...t, regions: REGIONS, duration: DURATION, server: async () => ({ words: GAPPY, engine: "whisper.cpp" }), device: async () => ({ words: FULL.filter((w) => w.start < 9) }) });
    expect(out.kind).toBe("words");
    if (out.kind === "words") {
      expect(out.words.some((w) => w.start > 4 && w.start < 9)).toBe(true);
      expect(out.unrecognised?.some((s) => s.end > 9 && s.start < 14)).toBe(true);
    }
  });
});

describe("conservative VAD and the sound sent to the server", () => {
  const RATE = 16_000;
  /** steady music at −30 dBFS all through, a voice +4 dB above it from 3 s to 14 s */
  function voiceOverMusic(): Float32Array {
    const w = new Float32Array(DURATION * RATE);
    for (let i = 0; i < w.length; i++) {
      const t = i / RATE;
      const music = 0.045 * Math.sin(2 * Math.PI * 220 * t);
      const voice = t > 3 && t < 14 ? 0.035 * Math.sin(2 * Math.PI * 180 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 4 * t)) : 0;
      w[i] = music + voice;
    }
    return w;
  }
  it("a voice only a few dB over music is kept by the recogniser's VAD (and padded ±0.3 s)", () => {
    const loose = transcriptionWindows(speechRegions(voiceOverMusic(), RATE, 0, DURATION, { loose: true }), DURATION);
    const given = loose.reduce((a, w) => a + Math.min(w.end, 14) - Math.max(w.start, 3), 0);
    expect(given).toBeGreaterThan(10);
  });
  it("the editor's WAV is what the server reads (16 kHz mono 16-bit)", () => {
    const pcm = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 10) * 0.5);
    const back = wavToFloat(Buffer.from(encodeWav(pcm)));
    expect(back.length).toBe(1600);
    expect(Math.abs(back[100] - pcm[100])).toBeLessThan(1e-3);
    expect(() => wavToFloat(Buffer.from("not a wav file at all, definitely not RIFF....."))).toThrow();
  });
});

describe("holes only for the fallback engine (08.12: whisper on 71 s for a 5 s hole)", () => {
  it("the second engine gets the holes of the first, the first gets null", async () => {
    const { holeWindows } = await import("@/lib/video-editor/speech-engines");
    const seen: Array<unknown> = [];
    await recogniseByQuality({ engines: ["gemini", "whisper"], run: async (e, holes) => { seen.push(holes); return { words: e === "gemini" ? GAPPY : [], name: e }; }, regions: REGIONS, duration: DURATION, log: () => undefined });
    expect(seen[0]).toBeNull();
    expect(Array.isArray(seen[1])).toBe(true);
    expect(holeWindows([{ start: 0.1, end: 5.3 }, { start: 5.8, end: 6.5 }, { start: 20, end: 20.1 }], 71)).toEqual([{ start: 0, end: 6.9 }, { start: 19.6, end: 20.5 }]);
  });
});

describe("hole fill: Gemini on the hole audio first, one whisper run for all holes, a hard cap (10.12: 8 s of holes sat 4+ min)", () => {
  it("Gemini's own holes go back to Gemini first; whisper only when they stay empty", async () => {
    const calls: Array<[string, unknown]> = [];
    const r = await recogniseByQuality({
      engines: ["gemini", "whisper"], regions: REGIONS, duration: DURATION, log: () => undefined, holeRetry: (e) => e === "gemini",
      run: async (e, holes) => { calls.push([e, holes]); return { words: holes ? FULL.filter((w) => w.start > 3 && w.end < 14) : GAPPY, name: e }; },
    });
    expect(calls.map((c) => c[0])).toEqual(["gemini", "gemini"]);
    expect(calls[0][1]).toBeNull();
    expect(Array.isArray(calls[1][1])).toBe(true);
    expect(r.engine).toBe("gemini + gemini");
    expect(coverageHole(speechCoverage(r.words, REGIONS))).toBe(false);
    const empty: string[] = [];
    await recogniseByQuality({ engines: ["gemini", "whisper"], regions: REGIONS, duration: DURATION, log: () => undefined, holeRetry: (e) => e === "gemini",
      run: async (e, holes) => { empty.push(e); return { words: !holes ? GAPPY : e === "whisper" ? FULL : [], name: e }; } });
    expect(empty).toEqual(["gemini", "gemini", "whisper"]);
  });
  it("Polar (whisper only): no retry engine, the whole clip once", async () => {
    const calls: string[] = [];
    await recogniseByQuality({ engines: ["whisper"], regions: REGIONS, duration: DURATION, log: () => undefined, holeRetry: (e) => e === "gemini",
      run: async (e) => { calls.push(e); return { words: GAPPY, name: e }; } });
    expect(calls).toEqual(["whisper"]);
  });
  it("the cap: a hole fill that does not finish in the budget is stopped (its signal aborted); the captions go out with the hole «не распознано»", async () => {
    const log: string[] = [];
    let sig: AbortSignal | undefined;
    const t0 = Date.now();
    const r = await recogniseByQuality({
      engines: ["gemini", "whisper"], regions: REGIONS, duration: DURATION, log: (l) => log.push(l), holeBudgetMs: 150,
      run: async (e, holes, signal) => { if (!holes) return { words: GAPPY, name: e }; sig = signal; return new Promise(() => undefined); },
    });
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(sig?.aborted).toBe(true);
    expect(r.words).toEqual(GAPPY);
    expect(r.unrecognised.some((s) => s.start <= 3.5 && s.end >= 13.5)).toBe(true);
    expect(log.join("\n")).toMatch(/budget 0 s spent|budget/);
  });
  it("the budget is 60 s for clips up to 3 min", async () => {
    const { holeBudgetMs } = await import("@/lib/video-editor/speech-engines");
    expect(holeBudgetMs(71)).toBe(60_000);
    expect(holeBudgetMs(180)).toBe(60_000);
  });
  it("several hole windows → one sound with silence between them; words map back to the clip's times", async () => {
    const { concatWindows, cutWordsToClip, cutTimeToClip } = await import("@/lib/video-editor/speech-engines");
    const pcm = new Float32Array(71 * 16_000);
    for (let i = 0; i < pcm.length; i++) pcm[i] = (i % 100) / 1000;
    const cut = concatWindows(pcm, [{ start: 0, end: 5.7 }, { start: 54.4, end: 56.8 }], 16_000, 0.5);
    expect(cut.parts).toEqual([{ src: 0, at: 0, len: 5.7 }, { src: 54.4, at: 6.2, len: expect.closeTo(2.4, 5) }]);
    expect(cut.seconds).toBeCloseTo(8.6, 5);
    expect(cut.pcm.length).toBe(Math.round(8.6 * 16_000));
    // the samples are the clip's own: the second piece starts with the sample at 54.4 s; the gap is silence
    expect(cut.pcm[Math.round(6.2 * 16_000) + 7]).toBeCloseTo(pcm[Math.round(54.4 * 16_000) + 7], 6);
    expect(cut.pcm[Math.round(5.9 * 16_000)]).toBe(0);
    expect(cutTimeToClip(cut.parts, 1.25)).toBe(1.25);
    expect(cutTimeToClip(cut.parts, 7.0)).toBeCloseTo(55.2, 3);
    expect(cutTimeToClip(cut.parts, 5.8)).toBeCloseTo(5.7, 3); // in the gap: the nearest edge
    const words = cutWordsToClip(cut.parts, [{ text: "Labdien,", start: 0.3, end: 0.9 }, { text: "aizkari", start: 6.5, end: 7.1 }, { text: "beigas", start: 8.3, end: 9.0 }]);
    expect(words.map((w) => [w.text, w.start, w.end])).toEqual([["Labdien,", 0.3, 0.9], ["aizkari", 54.7, 55.3], ["beigas", 56.5, 56.8]]);
  });
});
