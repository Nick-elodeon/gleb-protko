import { describe, expect, it } from "vitest";
import { wordsFromWhisperJson } from "@/lib/video-editor/whisper-local";

describe("whisper.cpp json → words", () => {
  it("one word per segment, punctuation glued, sound tags dropped", () => {
    const r = wordsFromWhisperJson({ result: { language: "lv" }, transcription: [
      { offsets: { from: 0, to: 0 }, text: "" },
      { offsets: { from: 120, to: 480 }, text: " Aukstā" },
      { offsets: { from: 480, to: 900 }, text: " vanna" },
      { offsets: { from: 900, to: 950 }, text: "," },
      { offsets: { from: 1000, to: 1300 }, text: " [MUSIC]" },
      { offsets: { from: 1300, to: 1700 }, text: " lieliski" },
    ] });
    expect(r.language).toBe("lv");
    expect(r.words.map((w) => w.text)).toEqual(["Aukstā", "vanna,", "lieliski"]);
    expect(r.words[0]).toMatchObject({ start: 0.12, end: 0.48 });
  });
});

import { wordsFromWhisperTokens } from "@/lib/video-editor/whisper-local";
describe("whisper.cpp full json (DTW) → words", () => {
  it("word starts at the DTW time of its first token, sub-tokens glued", () => {
    const r = wordsFromWhisperTokens({ result: { language: "lv" }, transcription: [
      { offsets: { from: 0, to: 3000 }, text: " Aukstā vanna, lieliski", tokens: [
        { text: "[_BEG_]", offsets: { from: 0, to: 0 }, t_dtw: -1 },
        { text: " Auk", offsets: { from: 0, to: 300 }, t_dtw: 52 },
        { text: "stā", offsets: { from: 300, to: 600 }, t_dtw: 70 },
        { text: " vanna", offsets: { from: 600, to: 1100 }, t_dtw: 104 },
        { text: ",", offsets: { from: 1100, to: 1150 }, t_dtw: 140 },
        { text: " lieliski", offsets: { from: 1500, to: 2400 }, t_dtw: 161 },
      ] },
    ] })!;
    expect(r.words.map((w) => w.text)).toEqual(["Aukstā", "vanna,", "lieliski"]);
    expect(r.words[0].start).toBeCloseTo(0.52); expect(r.words[1].start).toBeCloseTo(1.04); expect(r.words[0].end).toBeCloseTo(1.04);
  });
});

describe("whisper tokens with split letters", () => {
  it("letters come from the segment text, times from the tokens", () => {
    const r = wordsFromWhisperTokens({ transcription: [{ offsets: { from: 0, to: 2000 }, text: " Brauksim nākamnedēļ", tokens: [
      { text: " Brauk", t_dtw: 10 }, { text: "sim", t_dtw: 40 }, { text: " nākamned", t_dtw: 80 }, { text: "�", t_dtw: 120 }, { text: "�", t_dtw: 125 },
    ] }] })!;
    expect(r.words.map((w) => w.text)).toEqual(["Brauksim", "nākamnedēļ"]);
    expect(r.words[1].start).toBeCloseTo(0.8);
  });
});
