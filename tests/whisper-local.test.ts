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
