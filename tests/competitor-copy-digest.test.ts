/** M5-6/M5-7: anti-copy similarity, digest validator and manual fallback. */
import { describe, it, expect } from "vitest";
import { similarity, compareWithCorpus, COPY_WARN, COPY_BLOCK } from "@/lib/competitors/copy-check";
import { validateDigest, manualDigestText, type DigestInput } from "@/lib/competitors/digest";

describe("anti-copy", () => {
  const corpus = [{ text: "Ledus vanna ar piegādi Rīgā jau rīt, pasūti tagad un saņem atlaidi", source: "Google", competitor: "Miers" }];
  it("the same text scores 1, an unrelated one 0", () => { expect(similarity("a b c d e f", "a b c d e f")).toBe(1); expect(similarity("ledus vanna ar piegādi rīgā", "kafija ar pienu un cukuru šodien")).toBe(0); });
  it("a near copy is blocked, a partial overlap warns, an original passes", () => {
    const near = compareWithCorpus("Ledus vanna ar piegādi Rīgā jau rīt, pasūti tagad un saņem atlaidi!", corpus);
    expect(near!.score).toBeGreaterThanOrEqual(COPY_BLOCK);
    const part = compareWithCorpus("Ledus vanna ar piegādi Rīgā jau rīt. Mūsu cena ir skaidra, bez slēptiem maksājumiem un ar garantiju", corpus);
    if (part) expect(part.score).toBeLessThan(COPY_BLOCK);
    expect(compareWithCorpus("Aukstā ūdens terapija jūsu pagalmā: uzstādām un parādām, kā lietot", corpus)).toBeNull();
    expect(COPY_WARN).toBeLessThan(COPY_BLOCK);
  });
});

describe("digest validator", () => {
  const input: DigestInput = { business: "polar", events: [{ id: "e1", text: "Новый рекламодатель по «ледяная ванна»: Miers показывался 4 из 7 дней" }], names: ["Miers", "miers.lv"], adTexts: [] };
  const item = (o: Partial<{ eventId: string; summary: string; implication: string }>) => ({ items: [{ eventId: "e1", summary: "Появился новый рекламодатель, 4 из 7 дней", implication: "Усилить угол про доставку и сроки", ...o }] });
  it("a good output passes", () => expect(validateDigest(item({}), input)).toEqual([]));
  it("an invented number, an unknown event, a competitor name, a retaliation and a cabinet action are caught", () => {
    expect(validateDigest(item({ summary: "Показов 90" }), input).join()).toMatch(/Число 90/);
    expect(validateDigest(item({ eventId: "zzz" }), input).join()).toMatch(/нет в списке/);
    expect(validateDigest(item({ implication: "Побить Miers по цене" }), input).join()).toMatch(/назван конкурент/);
    expect(validateDigest(item({ implication: "Накликай по рекламе конкурента" }), input).join()).toMatch(/ответные/);
    expect(validateDigest(item({ implication: "Увеличь ставки в кампании" }), input).join()).toMatch(/кабинете/);
  });
  it("the manual fallback is a numbered list of the event texts", () => expect(manualDigestText([{ text: "A" }, { text: "B" }])).toBe("1. A\n2. B"));
});
