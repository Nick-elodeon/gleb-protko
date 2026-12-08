/**
 * Caption timing from the sound (owner 08.12: «some captions appear before the phrase is said, some after — fix the class of bug»).
 * Text from the best recogniser (Gemini), times from an acoustic model (whisper.cpp DTW): the DP alignment, the interpolation of words
 * the acoustic model did not hear, the clamping (monotonic, non-overlapping, inside the speech), the card rules, the fallback when the
 * aligner fails, and the job flow (aligned only after Gemini).
 */
import { describe, expect, it } from "vitest";
import { alignKey, alignSequences, alignToAcoustic, keySimilarity, MIN_WORD, PULL, tidyTimes, median, type TWord } from "@/lib/montage/acoustic-align";
import { alignTextToSound, ALIGN_MODEL, alignTimeoutMs } from "@/lib/video-editor/acoustic-align";
import { needsAlignment } from "@/lib/video-editor/speech-engines";
import { dtwPresetOf } from "@/lib/video-editor/whisper-local";
import { groupWords, GROUP_PRESETS } from "@/lib/montage/grouping";

const W = (text: string, start: number, end = start + 0.3): TWord => ({ text, start, end });
const words = (s: string, t0: number, step = 0.4) => s.split(" ").map((t, i) => W(t, t0 + i * step, t0 + i * step + step * 0.8));

describe("keys: lower case, no diacritics, Cyrillic ↔ Latin", () => {
  it("Latvian diacritics, Russian ё, punctuation", () => {
    expect(alignKey("Aizkari,")).toBe("aizkari");
    expect(alignKey("Transportlīdzekļus.")).toBe("transportlidzeklus");
    expect(alignKey("šūšana")).toBe(alignKey("susana"));
    expect(alignKey("Ещё")).toBe(alignKey("еще"));
    expect(alignKey("«Привет»")).toBe("privet");
  });
  it("a Russian word heard in Latin letters still matches; another word does not", () => {
    expect(keySimilarity(alignKey("шторы"), alignKey("shtory"))).toBeGreaterThanOrEqual(0.8);
    expect(keySimilarity(alignKey("шторы"), alignKey("окно"))).toBeLessThan(0.5);
  });
});

describe("DP alignment (Needleman–Wunsch)", () => {
  const keys = (s: string) => s.split(" ").map(alignKey);
  it("exact text: one to one", () => {
    const st = alignSequences(keys("tas mums ir devis"), keys("tas mums ir devis"));
    expect(st.map((s) => [s.a0, s.b0])).toEqual([[0, 0], [1, 1], [2, 2], [3, 3]]);
  });
  it("an inserted (hallucinated) heard word and a deleted script word are gaps; order is kept", () => {
    const st = alignSequences(keys("один два три четыре"), keys("один эээ два четыре"));
    const pairs = st.filter((s) => s.a0 >= 0 && s.b0 >= 0).map((s) => [s.a0, s.b0]);
    expect(pairs).toContainEqual([0, 0]); expect(pairs).toContainEqual([1, 2]); expect(pairs).toContainEqual([3, 3]);
    for (let k = 1; k < pairs.length; k++) { expect(pairs[k][0]).toBeGreaterThan(pairs[k - 1][0]); expect(pairs[k][1]).toBeGreaterThan(pairs[k - 1][1]); }
  });
  it("one word heard as two («aiz» + «kari») and two words heard as one", () => {
    const st = alignSequences(keys("jauni aizkari mājai"), keys("jauni aiz kari majai"));
    expect(st.find((s) => s.a0 === 1)).toMatchObject({ b0: 1, b1: 2 });
    const st2 = alignSequences(keys("в ужас тут"), keys("вужас тут"));
    expect(st2.find((s) => s.b0 === 0)).toMatchObject({ a0: 0, a1: 1 });
  });
  it("a misheard word (case ending) still pairs with its slot", () => {
    const st = alignSequences(keys("правильной интерпретации его"), keys("правильной терпритации его"));
    expect(st.find((s) => s.a0 === 1)).toMatchObject({ b0: 1 });
  });
});

describe("text on acoustic times", () => {
  const regions = [{ start: 0.5, end: 3.2 }, { start: 4.0, end: 7.0 }];
  it("matched words take the acoustic starts, whatever the estimate said (an LLM 1.2 s late)", () => {
    const heard = words("ми шьём шторы на заказ", 0.6, 0.5);
    const script = words("Мы шьём шторы на заказ.", 1.8, 0.5);
    const r = alignToAcoustic(script, heard, { regions, duration: 8 });
    expect(r.words.map((w) => w.text)).toEqual(["Мы", "шьём", "шторы", "на", "заказ."]);
    // the phrase's first word starts with its speech stretch (0.5), the rest where the acoustic model heard them
    expect(r.words[0].start).toBeCloseTo(0.5, 2);
    r.words.slice(1).forEach((w, i) => expect(w.start).toBeCloseTo(heard[i + 1].start, 2));
    expect(r.matched).toBe(5);
    expect(median(r.shifts)).toBeCloseTo(-1.2, 2);
  });
  it("words the model did not hear are interpolated between their matched neighbours, inside the speech", () => {
    const heard = [W("labdien", 0.6), W("mūsu", 4.1), W("veikals", 4.6)];
    const script = [W("Labdien", 0), W("un", 0), W("sveiki", 0), W("visiem", 0), W("mūsu", 0), W("veikalā", 0)];
    const r = alignToAcoustic(script, heard, { regions, duration: 8 });
    const t = r.words.map((w) => w.start);
    // «mūsu» opens the stretch after the pause: its onset (4.0) or where it was heard (4.1)
    expect(t[0]).toBeCloseTo(0.5, 2); expect(t[4]).toBeGreaterThanOrEqual(4.0); expect(t[4]).toBeLessThanOrEqual(4.1); expect(t[5]).toBeCloseTo(4.6, 2);
    for (const k of [1, 2, 3]) {
      expect(t[k]).toBeGreaterThan(t[k - 1]);
      expect(t[k]).toBeLessThan(t[4]);
      // never in the pause 3.2–4.0
      expect(t[k] < 3.2 || t[k] >= 4.0).toBe(true);
    }
  });
  it("a phrase's first word (DTW late after a pause) starts with its speech stretch; words inside a phrase and far-off starts stay", () => {
    const heard = [W("viens", 0.55), W("divi", 1.0), W("trīs", 4.45), W("četri", 4.9)];
    const r = alignToAcoustic(["viens", "divi", "trīs", "četri"].map((t) => W(t, 0)), heard, { regions, duration: 8 });
    expect(r.words.map((w) => +w.start.toFixed(2))).toEqual([0.5, 1.0, 4.0, 4.9]);
    const far = alignToAcoustic([W("trīs", 0)], [W("trīs", 4.0 + PULL + 0.2)], { regions, duration: 8 });
    expect(far.words[0].start).toBeCloseTo(4.0 + PULL + 0.2, 2);
  });
  it("music under the voice (one region from t ≈ 0, or an evenly loud clip): the first word stays where it was heard", async () => {
    const music = [{ start: 0, end: 7.9 }];
    expect(alignToAcoustic([W("Sveiki", 0)], [W("sveiki", 1.2)], { regions: music, duration: 8 }).words[0].start).toBeCloseTo(1.2, 2);
    // the VAD itself says the clip is evenly loud: steady «music» at one level, the voice only a little louder from 1.2 s
    const { speechRegions } = await import("@/lib/montage/vad-timings");
    const pcm = new Float32Array(16_000 * 8);
    let seed = 5; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
    for (let i = 0; i < pcm.length; i++) pcm[i] = rnd() * (i / 16_000 > 1.2 && i / 16_000 < 6 ? 0.3 : 0.2);
    const info: { evenLoud?: boolean } = {};
    const regs = speechRegions(pcm, 16_000, 0, 8, { info });
    expect(info.evenLoud).toBe(true);
    const r = alignToAcoustic([W("Sveiki", 0), W("visiem", 0)], [W("sveiki", 1.2), W("visiem", 1.7)], { regions: [{ start: 0.6, end: 6 }], duration: 8, evenLoud: info.evenLoud });
    expect(r.words[0].start).toBeCloseTo(1.2, 2);
    void regs;
  });
  it("a normal silence → speech onset still pulls; without enough quiet before the onset it does not; never more than PULL", () => {
    const regs = [{ start: 1.0, end: 3.0 }, { start: 3.6, end: 6.0 }];
    const ok = alignToAcoustic([W("a1", 0), W("b1", 0)], [W("a1", 1.4), W("b1", 4.1)], { regions: regs, duration: 12 });
    expect(ok.words.map((w) => +w.start.toFixed(2))).toEqual([1.0, 3.6]);
    const tight = [{ start: 1.0, end: 3.0 }, { start: 3.15, end: 6.0 }];
    expect(alignToAcoustic([W("a1", 0), W("b1", 0)], [W("a1", 1.4), W("b1", 3.6)], { regions: tight, duration: 12 }).words[1].start).toBeCloseTo(3.6, 2);
    expect(alignToAcoustic([W("b1", 0)], [W("b1", 3.6 + PULL + 0.1)], { regions: regs, duration: 12 }).words[0].start).toBeCloseTo(3.6 + PULL + 0.1, 2);
  });
  it("a filler the text left out («эээ») keeps the phrase's first word where it was heard (no pull over another word)", () => {
    const r = alignToAcoustic([W("Один", 0), W("Привет", 0)], [W("один", 0.6), W("эээ", 4.1), W("привет", 4.6)], { regions, duration: 8 });
    expect(r.words[1].start).toBeCloseTo(4.6, 2);
  });
  it("a DTW start a little before the speech (in the pause) snaps to the onset", () => {
    const r = alignToAcoustic([W("Sveiki", 9)], [W("sveiki", 3.85)], { regions, duration: 8 });
    expect(r.words[0].start).toBeCloseTo(4.0, 2);
  });
  it("monotonic, non-overlapping, inside the clip, min duration — even from messy input", () => {
    const messy = [W("a", 2, 9), W("b", 1.5, 1.6), W("c", 1.5, 1.4), W("d", 8.5, 9.5), W("e", 8.6, 8.6)];
    const out = tidyTimes(messy, regions, 8);
    for (let i = 0; i < out.length; i++) {
      expect(out[i].start).toBeGreaterThanOrEqual(0); expect(out[i].end).toBeLessThanOrEqual(8);
      expect(out[i].end).toBeGreaterThanOrEqual(out[i].start);
      if (i) expect(out[i].start).toBeGreaterThan(out[i - 1].start);
      if (i + 1 < out.length) { expect(out[i].end).toBeLessThanOrEqual(out[i + 1].start); if (out[i + 1].start - out[i].start >= MIN_WORD) expect(out[i].end - out[i].start).toBeGreaterThanOrEqual(MIN_WORD - 1e-9); }
    }
  });
  it("a word ends with its speech stretch (no caption hanging over the pause)", () => {
    const r = alignToAcoustic([W("viens", 0), W("divi", 0)], [W("viens", 2.9, 4.0), W("divi", 4.0, 4.4)], { regions, duration: 8 });
    expect(r.words[0].end).toBeLessThanOrEqual(3.25 + 1e-9);
  });
  it("nothing heard: the estimate stays", () => {
    const script = words("a b c", 1);
    expect(alignToAcoustic(script, [], { regions, duration: 8 }).words).toEqual(script);
  });
});

describe("cards follow the spoken words", () => {
  it("a card starts at its first word's start and ends by its last word's end + a short hold, never over the next card", () => {
    const ws = "Мы шьём шторы. На заказ в Риге, быстро и недорого.".split(" ").map((t, i) => ({ id: i, text: t, start: 0.5 + i * 0.45, end: 0.5 + i * 0.45 + 0.35 }));
    const cards = groupWords(ws, GROUP_PRESETS.phrase);
    cards.forEach((c, k) => {
      expect(c.start).toBe(ws[c.from].start);
      expect(c.end).toBeGreaterThanOrEqual(ws[c.to].end);
      expect(c.end).toBeLessThanOrEqual(ws[c.to].end + 0.18 + 1e-9);
      if (cards[k + 1]) expect(c.end).toBeLessThanOrEqual(cards[k + 1].start + 1e-9);
    });
  });
});

describe("the server step", () => {
  const pcm = new Float32Array(16_000 * 8);
  const regions = [{ start: 0.5, end: 7.5 }];
  const script = words("mēs šujam aizkarus Rīgā", 2.0, 0.5);
  it("aligns and logs «align: <model>, matched N/M words, median shift X s»", async () => {
    const log: string[] = [];
    const r = await alignTextToSound({ pcm, words: script, language: "lv", regions, duration: 8, log: (l) => log.push(l), hear: async () => words("mes sujam aizkarus riga", 0.8, 0.5) });
    expect(r.aligned).toBe(true);
    expect(r.words[0].start).toBeCloseTo(0.8, 2); // speech over 7 of 8 s: region edges are not onsets, no pull
    expect(r.words[1].start).toBeCloseTo(1.3, 2);
    expect(log[0]).toMatch(/^align: ggml-base-q5_1, matched 4\/4 words, median shift -1\.20 s/u);
  });
  it("a failing or slow aligner keeps the estimated times (the captions are still delivered) and says so", async () => {
    const log: string[] = [];
    const fail = await alignTextToSound({ pcm, words: script, language: "lv", regions, duration: 8, log: (l) => log.push(l), hear: async () => { throw new Error("whisper exited 1"); } });
    expect(fail.aligned).toBe(false); expect(fail.words).toEqual(script);
    const slow = await alignTextToSound({ pcm, words: script, language: "lv", regions, duration: 8, log: (l) => log.push(l), timeoutMs: 50, hear: () => new Promise(() => {}) });
    expect(slow.aligned).toBe(false); expect(slow.words).toEqual(script);
    expect(log.join("\n")).toMatch(/failed — whisper exited 1 — kept the estimated times/u);
    expect(log.join("\n")).toMatch(/timed out .* kept the estimated times/u);
  });
  it("another speech than the text (few matches): the estimate stays", async () => {
    const log: string[] = [];
    const r = await alignTextToSound({ pcm, words: script, language: "lv", regions, duration: 8, log: (l) => log.push(l), hear: async () => words("hello world this is something else", 0.6) });
    expect(r.aligned).toBe(false);
    expect(log[0]).toMatch(/matched only/u);
  });
  it("the model, its DTW preset and the time limit", () => {
    expect(ALIGN_MODEL({} as NodeJS.ProcessEnv)).toBe("/opt/whisper/ggml-base-q5_1.bin");
    expect(dtwPresetOf("/opt/whisper/ggml-base-q5_1.bin")).toBe("base");
    expect(dtwPresetOf("/opt/whisper/ggml-small.bin")).toBe("small");
    expect(dtwPresetOf("/opt/whisper/ggml-large-v3-turbo-q5_0.bin")).toBe("large.v3.turbo");
    expect(alignTimeoutMs(71)).toBeLessThanOrEqual(95_000);
  });
  it("only Gemini's times are aligned; whisper and cloud word timestamps are acoustic already", () => {
    expect(needsAlignment("gemini")).toBe(true);
    expect(needsAlignment("whisper")).toBe(false);
    expect(needsAlignment("cloud")).toBe(false);
  });
});

describe("words the acoustic model heard differently", () => {
  const regions = [{ start: 0.5, end: 3.0 }, { start: 4.0, end: 7.0 }];
  it("an unmatched script word takes the time of the unmatched heard word in its place («ASV» heard as «Aiz»), not the previous phrase's tail", () => {
    const heard = [W("mikro", 2.0), W("istēksnis.", 2.5), W("Aiz", 4.3), W("vēja", 4.6), W("ingenierkorpus", 5.0)];
    const script = ["mikroizteiksmes.", "ASV", "Inženieru", "korpuss"].map((t) => W(t, 0));
    const r = alignToAcoustic(script, heard, { regions, duration: 8 });
    expect(r.words[1].start).toBeGreaterThanOrEqual(4.0);
    expect(r.words[1].start).toBeLessThanOrEqual(4.3);
  });
  it("nothing heard after a sentence end: the run starts with the next speech stretch", () => {
    const heard = [W("beigas.", 2.2), W("trīs", 5.5)];
    const script = ["beigas.", "viens", "divi", "trīs"].map((t) => W(t, 0));
    const r = alignToAcoustic(script, heard, { regions, duration: 8 });
    expect(r.words[1].start).toBeGreaterThanOrEqual(4.0);
    expect(r.words[2].start).toBeLessThan(5.5);
  });
});

describe("the sound on the video's timeline (a late-starting audio track)", () => {
  it("decoded samples are delayed by the audio track's start; AAC priming (negative) and tiny offsets change nothing", async () => {
    const { onVideoTimeline, FFMPEG_KEEP_AUDIO_START } = await import("@/lib/video-editor/audio");
    const s = new Float32Array(16_000).fill(0.5);
    const late = onVideoTimeline(s, 16_000, 0.478);
    expect(late.length).toBe(16_000 + Math.round(0.478 * 16_000));
    expect(late[Math.round(0.478 * 16_000) - 1]).toBe(0);
    expect(late[Math.round(0.478 * 16_000)]).toBe(0.5);
    expect(onVideoTimeline(s, 16_000, -0.021)).toBe(s);
    expect(onVideoTimeline(s, 16_000, 0.002)).toBe(s);
    expect(FFMPEG_KEEP_AUDIO_START).toEqual(["-af", "aresample=async=1:first_pts=0"]);
  });
});
