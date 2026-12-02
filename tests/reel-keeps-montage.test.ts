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

import { reviseScope, lockToScope } from "@/lib/montage/claude/plan";
import { applyPlaqueTexts, plaqueSlots } from "@/lib/video-editor/caption-text";
describe("a request changes only what it names", () => {
  it("captions request locks cuts and plaques", () => {
    expect(reviseScope("сделай титры на латышском")).toEqual({ cuts: false, captions: true, animations: false });
    expect(reviseScope("обрежь начало")).toEqual({ cuts: true, captions: false, animations: false });
    expect(reviseScope("поменяй плашку в конце")).toEqual({ cuts: false, captions: false, animations: true });
    expect(reviseScope("сделай лучше")).toEqual({ cuts: true, captions: true, animations: true });
    const plan = { summary: "a", cuts: [{ startSec: 1, endSec: 2, reason: "x" }], captions: { top: 1 }, animations: [{ name: "A" }] } as never;
    const next = { summary: "b", cuts: [], captions: { top: 2 }, animations: [] } as never;
    const out = lockToScope(plan, next, reviseScope("титры крупнее")) as unknown as { cuts: unknown[]; captions: { top: number }; animations: unknown[] };
    expect(out.cuts).toHaveLength(1); expect(out.animations).toHaveLength(1); expect(out.captions.top).toBe(2);
  });
  it("plaque words are translated, numbers and colours are not", () => {
    const doc = { anims: [{ props: { dur: 2, words: ["ЧЕСТНЫЙ", "ОБЗОР"], color: "#fff", kicker: "Итог" } }] };
    const p = plaqueSlots(doc);
    expect(p.texts).toEqual(["ЧЕСТНЫЙ", "ОБЗОР", "Итог"]);
    const out = applyPlaqueTexts(doc, p.slots, ["godīgs", "apskats", "Secinājums"]) as { anims: { props: Record<string, unknown> }[] };
    expect(out.anims[0].props.words).toEqual(["GODĪGS", "APSKATS"]);
    expect(out.anims[0].props.kicker).toBe("Secinājums");
    expect(out.anims[0].props.color).toBe("#fff");
  });
});

import { sentencesOf, spreadOverCards } from "@/lib/video-editor/caption-text";
describe("subtitles in another language go by whole sentences", () => {
  it("joins cards into sentences and spreads the translation back over the same cards", () => {
    const cards = ["Так, у нас", "честный обзор на связь.", "Нам говорят,", "что дешевле."];
    const g = sentencesOf(cards);
    expect(g).toEqual([[0, 1], [2, 3]]);
    const out = spreadOverCards(cards, g, ["Tātad, mūsu godīgais apskats.", "Mums saka, ka lētāk."]);
    expect(out).toHaveLength(4);
    expect(out.join(" ")).toBe("Tātad, mūsu godīgais apskats. Mums saka, ka lētāk.");
    expect(out.every((x) => x.length > 0)).toBe(true);
  });
});

import { hasTrack, rememberTrack, switchTrack } from "@/lib/video-editor/caption-text";
describe("stored subtitle tracks: one press switches RU ⇄ LV", () => {
  it("keeps both languages and switches words and plaque texts without AI", () => {
    const ru = { speechLanguage: "ru" as const, words: [{ text: "Так," }, { text: "обзор" }], anims: [{ name: "Hook", props: { words: ["ЧЕСТНЫЙ", "ОБЗОР"], dur: 2 } }] };
    const saved = rememberTrack(ru);
    const lv = { ...saved, captionLanguage: "lv" as const, words: [{ text: "Tātad," }, { text: "apskats" }], anims: [{ name: "Hook", props: { words: ["GODĪGS", "APSKATS"], dur: 2 } }] };
    const both = rememberTrack(lv);
    expect(hasTrack(both, "ru") && hasTrack(both, "lv")).toBe(true);
    const back = switchTrack(both, "ru")!;
    expect(back.words.map((w) => w.text)).toEqual(["Так,", "обзор"]);
    expect((back.anims as { props: { words: string[]; dur: number } }[])[0].props).toEqual({ words: ["ЧЕСТНЫЙ", "ОБЗОР"], dur: 2 });
    expect(back.captionLanguage).toBe("ru");
    const again = switchTrack(back, "lv")!;
    expect(again.words.map((w) => w.text)).toEqual(["Tātad,", "apskats"]);
  });
});
