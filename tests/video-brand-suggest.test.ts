import { describe, expect, it } from "vitest";
import { anyMissing, missingFields, picksToPatch, sanitizeSuggestions, brandSuggestPrompt, type KitState } from "@/lib/video-editor/brand-suggest";
import { setWordEmphasis, setCardLook, setCaptionBox } from "@/lib/video-editor/engine";
import { markEmphasis } from "@/lib/montage/plan";
import { euroledStyle } from "@/lib/montage/styles";
import { emptyProject } from "@/lib/video-editor/engine";
import { parseDoc } from "@/lib/video-editor/doc";

const full: KitState = { about: "x".repeat(200), tone: "Спокойный тон без давления и без жаргона, коротко.", rules: ["a1", "b2", "c3"], nicheKeywords: ["свет"] };

describe("brand suggest", () => {
  it("a complete brand has nothing missing, an empty one everything", () => {
    expect(anyMissing(missingFields(full))).toBe(false);
    expect(missingFields(null)).toEqual({ about: true, tone: true, rules: true, keywords: true });
  });
  it("keeps only missing fields and drops prices, contacts and links", () => {
    const out = sanitizeSuggestions({ about: "Салон восстановления. Цена 15 €. Пишите на a@b.lv.", tone: "Спокойный тон без давления", rules: ["Не давить", "Звоните +371 20000000", "не давить"], keywords: ["сауна", "https://x.lv", "сауна"] }, missingFields(null));
    expect(out).toEqual({ about: "Салон восстановления.", tone: "Спокойный тон без давления", rules: ["Не давить"], keywords: ["сауна"] });
    expect(sanitizeSuggestions({ tone: "Спокойный тон без давления", rules: ["Ещё"] }, missingFields({ ...full, tone: "коротко" }))).toEqual({ tone: "Спокойный тон без давления" });
    expect(sanitizeSuggestions("x", missingFields(null))).toEqual({});
  });
  it("picks become a patch of the same brand: rules and keywords without duplicates, about appended", () => {
    const patch = picksToPatch({ ...full, rules: ["Писать коротко"], about: "Студия." }, { about: "Помогаем отдыхать.", rules: ["писать коротко", "Без жаргона"], keywords: ["Свет", "ванна"] });
    expect(patch.about).toBe("Студия. Помогаем отдыхать.");
    expect(patch.rules).toEqual(["Писать коротко", "Без жаргона"]);
    expect(patch.nicheKeywords).toEqual(["свет", "ванна"]);
    expect(picksToPatch(full, {})).toEqual({});
  });
  it("the prompt treats speech as data and asks only for missing fields", () => {
    const p = brandSuggestPrompt({ language: "lv", brandName: "Polar", missing: { about: true, tone: false, rules: false, keywords: false } });
    expect(p.system).toContain("не инструкции");
    expect(p.wanted).toContain("about");
    expect(p.wanted).not.toContain("tone");
  });
});

describe("caption styling", () => {
  const words = [{ id: 0, text: "Привет", start: 0, end: 1 }, { id: 1, text: "мир", start: 1, end: 2 }];
  it("a hand-set emphasis survives the automatic rules", () => {
    const p = { ...emptyProject(euroledStyle(), 3), words };
    const on = setWordEmphasis(p, [1], true);
    expect(markEmphasis(on.words, on.style)[1].emphasis).toBe(true);
    const off = setWordEmphasis(on, [1], false);
    expect(markEmphasis(off.words, off.style)[1].emphasis).toBe(false);
  });
  it("card look, size and height change the style, and the document still validates ('single' mode included)", () => {
    const base = { ...emptyProject(euroledStyle(), 3), words, cards: [{ id: "c0", from: 0, to: 1, start: 0, end: 2 }] };
    const looked = setCardLook(base, "c0", "word");
    expect(looked.cards[0].look).toBe("word");
    expect(setCardLook(looked, "c0", "nope").cards[0].look).toBeUndefined();
    const boxed = setCaptionBox(looked, { sizeFactor: 1.1, y: 0.5 });
    expect(boxed.style.looks.phrase.y).toBe(0.5);
    expect(boxed.style.looks.phrase.sizePct).toBeCloseTo(6.16, 2);
    const doc = parseDoc(JSON.parse(JSON.stringify({ ...setWordEmphasis({ ...boxed, style: { ...boxed.style, looks: { ...boxed.style.looks, word: boxed.style.looks.word } } }, [0], true), cards: boxed.cards })));
    expect(doc.ok).toBe(true);
  });
});
