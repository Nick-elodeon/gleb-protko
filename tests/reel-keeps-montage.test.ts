import { describe, expect, it } from "vitest";
import { VIDEO_CHANGE_RE } from "@/lib/video-editor/service";

describe("Reels: video changes go to the montage, never to a text redo", () => {
  it.each(["сделай титры на латышском", "переведи субтитры", "обрежь начало", "добавь музыку", "сделай ролик короче", "убери плашку"])("%s → montage", (s) => {
    expect(VIDEO_CHANGE_RE.test(s)).toBe(true);
  });
  it.each(["короче подпись", "добавь призыв записаться", "другой заголовок обложки", "больше хэштегов"])("%s → text redo", (s) => {
    expect(VIDEO_CHANGE_RE.test(s)).toBe(false);
  });
});

import { applyCardTexts, cardTexts } from "@/lib/video-editor/caption-text";
describe("caption translation keeps the montage", () => {
  it("only words on screen change; cards, times and cuts stay", () => {
    const doc = {
      duration: 10, speechLanguage: "ru", cuts: [{ start: 1, end: 2 }], overlays: [], zooms: [], captionOff: [],
      words: [{ id: 0, text: "Шторы", start: 0, end: 0.5 }, { id: 1, text: "не", start: 0.5, end: 0.7 }, { id: 2, text: "наши", start: 0.7, end: 1 }, { id: 3, text: "Классно", start: 3, end: 4 }],
      cards: [{ id: "c1", from: 0, to: 2, start: 0, end: 1 }, { id: "c2", from: 3, to: 3, start: 3, end: 4 }],
    };
    type W = { text: string; raw?: string; start: number };
    const out = applyCardTexts(doc as never, ["Aizkari nav mūsu", "Lieliski"], "lv") as unknown as { words: W[]; cards: unknown; cuts: unknown };
    expect(cardTexts(out as never)).toEqual(["Aizkari nav mūsu", "Lieliski"]);
    expect(out.words.map((w) => w.start)).toEqual([0, 0.5, 0.7, 3]);
    expect(out.words[0].raw).toBe("Шторы");
    expect(out.cards).toEqual(doc.cards);
    expect(out.cuts).toEqual(doc.cuts);
  });
});
