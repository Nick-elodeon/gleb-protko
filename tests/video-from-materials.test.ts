import { describe, it, expect } from "vitest";
import { cleanSegments, speechWindows, wordsOnOutput } from "@/lib/video-editor/from-materials";

describe("ролик из материалов: чистые правила", () => {
  it("речь режется на куски до 20 с, близкие отрезки склеиваются", () => {
    expect(speechWindows([{ start: 0, end: 5 }, { start: 5.5, end: 9 }, { start: 20, end: 61 }])).toEqual([
      { start: 0, end: 9 }, { start: 20, end: 40 }, { start: 40, end: 60 }, { start: 60, end: 61 },
    ]);
    expect(speechWindows([{ start: 0, end: 0.2 }])).toEqual([]);
  });

  it("куски Claude: внутри клипа, без наложений, не короче 0,8 с, всего не больше 58 с", () => {
    const d = [30, 100];
    const out = cleanSegments([
      { clip: 0, start: -2, end: 4 }, { clip: 0, start: 3, end: 6 }, { clip: 5, start: 0, end: 3 }, { clip: 1, start: 10, end: 10.3 },
      { clip: 1, start: 20, end: 70 }, { clip: 1, start: 80, end: 99 },
    ], d);
    expect(out).toEqual([
      { clip: 0, start: 0, end: 4 }, { clip: 0, start: 4, end: 6 }, { clip: 1, start: 20, end: 70 }, { clip: 1, start: 80, end: 82 },
    ]);
    expect(out.reduce((n, s) => n + s.end - s.start, 0)).toBeCloseTo(58);
  });

  it("слова переносятся на новую шкалу, слова вне кусков выпадают", () => {
    const w = (id: number, text: string, start: number, end: number) => ({ id, text, start, end });
    const words = wordsOnOutput(
      [{ clip: 1, start: 10, end: 12 }, { clip: 0, start: 0, end: 1 }],
      [[w(0, "раз", 0.1, 0.5), w(1, "два", 2, 3)], [w(0, "кухня", 10.2, 10.8), w(1, "свет", 11.5, 12.6)]],
    );
    expect(words.map((x) => [x.id, x.text, x.start, x.end])).toEqual([[0, "кухня", 0.2, 0.8], [1, "раз", 2.1, 2.5]]);
  });
});
