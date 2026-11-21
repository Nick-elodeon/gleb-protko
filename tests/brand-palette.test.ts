/** Q1: палитра брендов. По умолчанию ничего не меняется; «предложение» трогает только цвета бренда; контраст «ореха» ≥ 4.5. */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { BRAND_VARS, PALETTES, checkPalette, contrast, normalizePalette, paletteCss, rootVars, triplet } from "@/lib/brand-palette";
import { SETTINGS_DEFAULTS } from "@/lib/settings-defaults";

const css = readFileSync("src/app/globals.css", "utf8");
const rootBlock = /:root\s*\{([^}]*)\}/.exec(css)![1]!;
const cssVar = (n: string) => new RegExp(`${n}:\\s*([0-9 ]+);`).exec(rootBlock)?.[1]?.trim();

describe("brand-palette: по умолчанию как сейчас", () => {
  it("настройка по умолчанию «current», мусор тоже даёт «current»", () => {
    expect(SETTINGS_DEFAULTS["brand.palette"]).toBe("current");
    for (const v of [undefined, null, "", "x", 1, "Proposal"]) expect(normalizePalette(v)).toBe("current");
    expect(normalizePalette("proposal")).toBe("proposal");
  });
  it("paletteCss(current) пустая: страница не меняется", () => expect(paletteCss("current")).toBe(""));
  it(":root в globals.css совпадает с палитрой «current»", () => {
    for (const [k, v] of Object.entries(rootVars("current"))) expect(cssVar(k), k).toBe(v);
  });
});

describe("brand-palette: предложение меняет только цвета бренда", () => {
  const out = paletteCss("proposal");
  it("Polar остаётся прежним синим, HomeStory становится «орехом»", () => {
    expect(PALETTES.proposal.polar).toEqual(PALETTES.current.polar);
    expect(PALETTES.proposal.homestory.brand).toBe("#6E5A4B");
    expect(out).toContain(`--home:${triplet("#6E5A4B")}`);
    expect(out).not.toContain("--polar:");
  });
  it("в CSS только переменные бренда, никаких статусов, чернил и фона", () => {
    const names = [...out.matchAll(/(--[a-z-]+):/g)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(BRAND_VARS as readonly string[]).toContain(n);
    for (const bad of ["--ok", "--warn", "--bad", "--accent", "--bg", "--ink", "--fg"]) expect(out).not.toContain(bad + ":");
    expect(out).toContain('[data-palette="proposal"]');
  });
});

describe("brand-palette: контраст и правило §6.1", () => {
  it("«орех» ≥ 4.5 на белом и на своём мягком фоне", () => {
    const { brand, soft } = PALETTES.proposal.homestory;
    expect(contrast(brand, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(contrast(brand, soft)).toBeGreaterThanOrEqual(4.5);
  });
  it("«предложение» проходит checkPalette целиком; «как сейчас» не меняем, даже если Polar на мягком фоне чуть ниже 4.5", () => {
    for (const c of checkPalette("proposal")) expect(c.problems.filter((x) => c.business === "homestory" || x !== "onSoft"), c.business).toEqual([]);
    for (const c of checkPalette("current")) expect(c.text, c.business).toBeGreaterThanOrEqual(4.5);
  });
  it("контраст считается верно: чёрный/белый = 21", () => expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 0));
});
