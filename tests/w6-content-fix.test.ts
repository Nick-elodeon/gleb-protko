import { describe, expect, it } from "vitest";
import { headlineFromBrief } from "@/lib/content/editor/blank";
import { hasRealText } from "@/lib/content/carousel/build";
import { detailRu } from "@/lib/content/carousel/checks";

const comp = (heads: string[], body = "") => ({ slides: heads.map((h, i) => ({ number: i + 1, copy: { headline: h, body } })) }) as never;

describe("w6 · заготовка карусели и проверки", () => {
  it("«Заголовок 2» и «Virsraksts» — не настоящий текст", () => {
    expect(hasRealText(comp(["Заголовок", "Заголовок 2", "Virsraksts 3", "Headline"]), "")).toBe(false);
    expect(hasRealText(comp(["Заголовок", "Своё слово"]), "")).toBe(true);
    expect(hasRealText(comp(["Заголовок"]), "Подпись")).toBe(true);
  });
  it("заголовок из брифа — первая фраза, не длиннее 80 знаков", () => {
    expect(headlineFromBrief("Первый визит в Polar: что взять с собой. Скидка новичкам 20%")).toBe("Первый визит в Polar: что взять с собой");
    expect(headlineFromBrief("слово ".repeat(40)).length).toBeLessThanOrEqual(80);
    expect(headlineFromBrief("   ")).toBe("");
  });
  it("пояснения проверок по-русски, без английского", () => {
    for (const code of ["CAPTION_MISSING", "DUPLICATE_RECENT", "CAPTION_TOO_LONG", "PLACEHOLDER_TEXT", "MISSING_CTA"]) {
      expect(detailRu(code, "the caption is empty")).not.toMatch(/[a-z]{4,}/u);
    }
    expect(detailRu("UNKNOWN_CODE", "some english text", 3)).toBe("слайд 3");
  });
});
