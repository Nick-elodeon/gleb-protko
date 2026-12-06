import { describe, expect, it } from "vitest";
import { tightenByWords } from "@/lib/video-editor/clean-speech";

const w = (text: string, start: number, end: number, raw?: string) => ({ text, start, end, raw });
describe("tightenByWords", () => {
  it("cuts only long gaps and the swear word, no shreds", () => {
    const words = [w("Es", 1, 1.3), w("eju", 1.35, 1.7), w("bļin", 1.8, 2.1, "**bļin"), w("vannā", 2.2, 2.7), w("tagad", 4.0, 4.4)];
    const out = tightenByWords([{ clip: 0, start: 0.5, end: 5 }], () => words);
    expect(out.every((p) => p.end - p.start >= 0.79)).toBe(true);
    // the swear word's time is not kept
    expect(out.some((p) => p.start < 1.95 && p.end > 1.95)).toBe(false);
    // the 1.3 s gap is cut, the short gaps are not
    expect(out.some((p) => p.start < 3.3 && p.end > 3.3)).toBe(false);
  });
  it("a piece without words stays whole", () => {
    expect(tightenByWords([{ clip: 1, start: 2, end: 5 }], () => [])).toEqual([{ clip: 1, start: 2, end: 5 }]);
  });
});
