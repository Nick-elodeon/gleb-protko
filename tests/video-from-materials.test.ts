import { describe, it, expect } from "vitest";
import { cleanSegments, phrasesOf, snapToPhrases, speechWindows, wordsOnOutput } from "@/lib/video-editor/from-materials";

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
    // a piece that would pass 58 s is left out whole (never cut mid-phrase)
    expect(out).toEqual([
      { clip: 0, start: 0, end: 4 }, { clip: 0, start: 4, end: 6 }, { clip: 1, start: 20, end: 70 },
    ]);
    expect(out.reduce((n, s) => n + s.end - s.start, 0)).toBeCloseTo(56);
  });

  it("куски начинаются и кончаются на паузах: целые фразы", () => {
    const phrases = phrasesOf([{ start: 1, end: 2 }, { start: 2.2, end: 4 }, { start: 5, end: 8 }, { start: 9, end: 12 }]);
    expect(phrases).toEqual([{ start: 1, end: 4 }, { start: 5, end: 8 }, { start: 9, end: 12 }]);
    // start inside phrase 1, end inside phrase 2 → whole phrases, padded but never into the neighbours
    expect(snapToPhrases({ clip: 0, start: 2.5, end: 6 }, phrases, 20)).toEqual({ clip: 0, start: 0.85, end: 8.15 });
    expect(snapToPhrases({ clip: 0, start: 8.9, end: 12.5 }, phrases, 12.6)).toEqual({ clip: 0, start: 8.75, end: 12.6 });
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

describe("титры у черновика из материалов", () => {
  it("слова без карточек титров получают карточки при открытии и после автомонтажа", async () => {
    const { toProject } = await import("@/lib/video-editor/doc");
    const { projectFromClaude } = await import("@/lib/montage/claude/plan");
    const words = [{ id: 0, text: "Честный", start: 0, end: 0.4 }, { id: 1, text: "обзор", start: 0.4, end: 0.8 }, { id: 2, text: "штор", start: 0.9, end: 1.3 }];
    const base = { duration: 5, words, cards: [], overlays: [], zooms: [], captionOff: [], style: { group: "phrase" }, frame: {} };
    const p = toProject(base as never);
    expect(p.cards.length).toBeGreaterThan(0);
    const c = projectFromClaude({ ...p, cards: [] }, { summary: "", cuts: [], captions: { top: 0.7, uppercase: false, accentWords: [], fontSize: 60, hiddenRanges: [] }, animations: [] } as never);
    expect(c.cards.length).toBeGreaterThan(0);
  });
});

import { wholeWords } from "@/lib/montage/claude/plan";
describe("вырезы монтажа не режут слова", () => {
  const words = [{ start: 0, end: 0.5 }, { start: 0.6, end: 1.2 }, { start: 2, end: 2.6 }];
  it("край внутри слова уходит на границу слова", () => {
    expect(wholeWords({ start: 0.45, end: 2.1 }, words)).toEqual({ start: 0.5, end: 2 });
    expect(wholeWords({ start: 0.7, end: 1.1 }, words)).toEqual({ start: 0.6, end: 1.2 });
    expect(wholeWords({ start: 1.3, end: 1.9 }, words)).toEqual({ start: 1.3, end: 1.9 });
  });
});

describe("cleanBroll", () => {
  it("keeps inserts inside the output, after the hook, without overlaps", async () => {
    const { cleanBroll } = await import("@/lib/video-editor/from-materials");
    const r = cleanBroll([
      { clip: 1, start: 2, end: 5, at: 0.5 },
      { clip: 1, start: 4, end: 20, at: 3 },
      { clip: 0, start: 1, end: 3, at: 7 },
      { clip: 9, start: 0, end: 2, at: 12 },
      { clip: 0, start: 1, end: 3, at: 29.5 },
    ], [30, 10], 30);
    expect(r[0]).toMatchObject({ clip: 1, at: 1.5 });
    expect(r.some((b) => b.clip === 9)).toBe(false);
    for (const b of r) { expect(b.end - b.start).toBeLessThanOrEqual(5); expect(b.at + (b.end - b.start)).toBeLessThanOrEqual(29.71); }
    for (let i = 1; i < r.length; i++) expect(r[i].at).toBeGreaterThanOrEqual(r[i - 1].at + (r[i - 1].end - r[i - 1].start));
  });
});
