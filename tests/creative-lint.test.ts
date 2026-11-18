/**
 * M1-9: the linter of posts. The corpus (tests/fixtures/lint-corpus) holds real texts of the brands (demo seeds, brand rules, the brand voice):
 * `clean.txt` must give ZERO block and warn findings (no false positives), `flagged.txt` must be caught at the expected level and code.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lintText, lintMusic, blocking, summarize, detectLang, LINT_DICT_VERSION, type Finding, type LintBusiness } from "@/lib/marketing/creative/lint";

const DIR = join(__dirname, "fixtures", "lint-corpus");
type Item = { business: LintBusiness; lang: string; expect: string[]; level?: string; text: string; line: number };
function parse(file: string): Item[] {
  const items: Item[] = []; let cur: Item | null = null;
  readFileSync(join(DIR, file), "utf8").split("\n").forEach((line, i) => {
    if (line.startsWith("# ")) return;
    if (line.startsWith("## ")) { const [b, lang, level, codes] = line.slice(3).split(" "); cur = { business: b as LintBusiness, lang, level: codes ? level : undefined, expect: (codes ?? "").split(",").filter(Boolean), text: "", line: i + 1 }; items.push(cur); return; }
    if (cur && line.trim()) cur.text += (cur.text ? "\n" : "") + line;
  });
  return items;
}
const worst = (f: Finding[]) => (f.some((x) => x.level === "block") ? "block" : f.some((x) => x.level === "warn") ? "warn" : "info");

describe("corpus: clean texts (no false positives)", () => {
  const clean = parse("clean.txt");
  it("the corpus is not trivial", () => { expect(clean.length).toBeGreaterThanOrEqual(25); expect(new Set(clean.map((c) => c.lang))).toEqual(new Set(["ru", "lv", "en"])); });
  for (const c of clean) it(`clean.txt:${c.line} ${c.business} ${c.lang}: ${c.text.slice(0, 40)}…`, () => {
    const f = lintText({ business: c.business, text: c.text }).filter((x) => x.level !== "info");
    expect(f.map((x) => `${x.code}:${x.term}`)).toEqual([]);
  });
});

describe("corpus: flagged texts", () => {
  const bad = parse("flagged.txt");
  it("the corpus covers every language and every level", () => {
    expect(new Set(bad.map((c) => c.lang))).toEqual(new Set(["ru", "lv", "en"]));
    expect(new Set(bad.map((c) => c.level))).toEqual(new Set(["block", "warn"]));
  });
  for (const c of bad) it(`flagged.txt:${c.line} ${c.business} ${c.lang} ${c.expect.join(",")}`, () => {
    const f = lintText({ business: c.business, text: c.text });
    for (const code of c.expect) expect(f.map((x) => x.code), `missing ${code} in «${c.text}»`).toContain(code);
    expect(worst(f)).toBe(c.level);
  });
});

describe("exceptions and boundaries", () => {
  const polar = (text: string) => lintText({ business: "polar", text });
  it("health / healthy / treat yourself / больше / от всего сердца / atjaunots grafiks pass", () => {
    for (const t of ["health", "Healthy lifestyle", "Treat yourself", "больше воды", "Больше", "от всего сердца", "atjaunots grafiks", "Atjaunots darba laiks"]) expect(polar(t), t).toEqual([]);
  });
  it("«боль» as a state word is not found inside «больше» and «большой»", () => {
    expect(polar("У вас большой выбор, больше чем вы думаете.")).toEqual([]);
    expect(polar("У вас боль в спине")[0]?.code).toBe("LINT_PERSONAL_ATTR");
  });
  it("heal is not found in healthy; cure is not found in secure or accurate", () => {
    expect(polar("Secure booking, accurate times, healthy habits")).toEqual([]);
    expect(polar("heals joints")[0]?.code).toBe("LINT_HEALTH_PROMISE");
  });
  it("a negation turns a promise into a hint, not a block", () => {
    const f = polar("Холод не лечит.");
    expect(f.map((x) => [x.code, x.level])).toEqual([["LINT_HEALTH_PROMISE", "info"]]);
    expect(polar("Cold water never cures anything.")[0].level).toBe("info");
  });
  it("«вы + состояние» needs a pronoun nearby: a state word alone is fine, another sentence does not count", () => {
    expect(polar("Депрессия — тема нашего подкаста.")).toEqual([]);
    expect(polar("Вы пришли. Депрессия не наша тема.")).toEqual([]);
    expect(polar("Вы страдаете от депрессии?")[0].code).toBe("LINT_PERSONAL_ATTR");
  });
  it("personal attributes: warn in a post, block in an ad", () => {
    expect(lintText({ business: "polar", text: "Are you suffering from anxiety?" })[0].level).toBe("warn");
    expect(lintText({ business: "polar", text: "Are you suffering from anxiety?", forAd: true })[0].level).toBe("block");
  });
  it("health rules apply to Polar only; superlatives to both", () => {
    expect(lintText({ business: "homestory", text: "Наша мастерская лечит шторы заботой" })).toEqual([]);
    expect(lintText({ business: "homestory", text: "Лучшие шторы" })[0].code).toBe("LINT_SUPERLATIVE");
  });
  it("prices: only those from the brief are allowed", () => {
    expect(lintText({ business: "polar", text: "Сеанс 25 €", allowedPrices: ["25 €"] })).toEqual([]);
    expect(lintText({ business: "polar", text: "Сеанс 30 €", allowedPrices: ["25 €"] })[0].code).toBe("LINT_PRICE");
    expect(lintText({ business: "polar", text: "Сеанс 25,00 eur", allowedPrices: ["25.00 €"] })).toEqual([]);
  });
  it("«бесплатно» is an info only; hashtags are linted too", () => {
    expect(lintText({ business: "homestory", text: "Замер бесплатно" }).map((f) => f.level)).toEqual(["info"]);
    expect(lintText({ business: "polar", text: "Холод", hashtags: ["#детокс"] })[0].code).toBe("LINT_HEALTH_CLAIM");
  });
  it("detectLang and the dictionary version", () => {
    expect(detectLang("Привет, мир")).toBe("ru"); expect(detectLang("Sveiki, ūdens")).toBe("lv"); expect(detectLang("Hello world")).toBe("en");
    expect(LINT_DICT_VERSION).toMatch(/^\d{4}-\d{2}-\d+$/);
  });
});

describe("music", () => {
  it("library music: info in a post, block in an ad", () => {
    expect(lintMusic({ music: "library", hasVideo: true, forAd: false })?.level).toBe("info");
    expect(lintMusic({ music: "library", hasVideo: true, forAd: true })?.level).toBe("block");
  });
  it("a video without an answer warns; own / licensed / none and a still image do not", () => {
    expect(lintMusic({ music: null, hasVideo: true, forAd: false })?.level).toBe("warn");
    expect(lintMusic({ music: null, hasVideo: false, forAd: false })).toBeNull();
    for (const m of ["own", "licensed", "none"]) expect(lintMusic({ music: m, hasVideo: true, forAd: true })).toBeNull();
  });
  it("lintText carries the music finding", () => {
    expect(lintText({ business: "polar", text: "Тишина", music: "library", forAd: true, hasVideo: true }).map((f) => f.code)).toContain("LINT_MUSIC");
  });
});

describe("what stops a publication", () => {
  const f = lintText({ business: "polar", text: "Купель укрепляет иммунитет. Лечит депрессию." });
  it("Polar: block and unconfirmed warn stop; a confirmed warn does not; a block never goes away", () => {
    expect(blocking(f, "polar").map((x) => x.code).sort()).toEqual(["LINT_HEALTH_CLAIM", "LINT_HEALTH_PROMISE"]);
    const acks = f.filter((x) => x.level === "warn").map((x) => ({ ruleCode: x.code, term: x.term }));
    expect(blocking(f, "polar", acks).map((x) => x.code)).toEqual(["LINT_HEALTH_PROMISE"]);
    expect(blocking(f, "polar", f.map((x) => ({ ruleCode: x.code, term: x.term }))).map((x) => x.code)).toEqual(["LINT_HEALTH_PROMISE"]);
  });
  it("HomeStory: only blocks stop", () => {
    expect(blocking(lintText({ business: "homestory", text: "Лучшие шторы" }), "homestory")).toEqual([]);
  });
  it("summary counts", () => { expect(summarize(f)).toEqual({ block: 1, warn: 1, info: 0 }); });
});
