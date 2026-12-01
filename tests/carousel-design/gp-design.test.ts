/** GP wiring of the Social Assist design engine: brand designs, layers in a design, measured text, tolerant reading (pure). */
import { describe, it, expect } from "vitest";
import { STYLE_PACK_DEFAULTS, type StylePack } from "@/lib/content/style-pack";
import { buildLayers, type LayerInput } from "@/lib/content/carousel/render";
import {
  brandDna, brandDesignOf, designBody, readPostDesign, rerollDesign, resolveBrandDesign, PICKABLE_TEMPLATES, DEFAULT_BRAND_DESIGN, type DesignBrand, type PostDesign,
} from "@/lib/content/carousel/design";
import { distance } from "@/lib/content-core/carousel-design/dna/vector";
import { layoutToSvg, wrapLines, type SlideLayout } from "@/lib/content-core/carousel-layout";
import { metricsFont, metricsFontResolver } from "@/lib/content-core/font-metrics";
import { checkLayout } from "@/lib/content-core/carousel-design/layout-qa";
import type { Kit } from "@/lib/content/carousel/brand";
import type { CarouselComposition } from "@/lib/content-core";

const style = (biz: "polar" | "homestory"): StylePack => ({ ...STYLE_PACK_DEFAULTS[biz], fonts: { heading: "Oswald", body: "Inter" }, carousel: { ...STYLE_PACK_DEFAULTS[biz].carousel, caps: true } });
const PALETTE = { homestory: ["#0D0F10", "#81361E", "#C8955A"], polar: ["#103159", "#4782A1", "#EDEDEF"] };
const brand = (biz: "polar" | "homestory"): DesignBrand => ({ business: biz, name: biz === "polar" ? "Polar Recovery Club" : "HomeStory", palette: PALETTE[biz], style: style(biz), hasLogo: false });
const kit = (biz: "polar" | "homestory") => ({
  business: biz, name: brand(biz).name, handle: "", address: "Brīvības 148A, Rīga", websiteUrl: "https://example.lv", palette: PALETTE[biz], style: style(biz), logoAssetId: null, carouselDesign: DEFAULT_BRAND_DESIGN,
}) as unknown as Kit;

const SLIDES = [
  { role: "hook", headline: "Шторы, которые держат тепло", body: "", accent: "тепло" },
  { role: "problem", headline: "3 ошибки при выборе штор", body: "Короткая ткань, тонкая подкладка и карниз без запаса: тепло уходит через окно." },
  { role: "benefit", headline: "Что мы предлагаем", body: "Лён двойного плетения\nБлэкаут-подкладка\nСкрытое потолочное крепление" },
  { role: "cta", headline: "Запишитесь на консультацию", body: "Шоурум в Риге.", cta: "Записаться" },
];
const composition = {
  version: 1, language: "ru", artDirection: "test art direction", humanReviewRequired: true,
  slides: SLIDES.map((c, i) => ({ number: i + 1, role: c.role, copy: { headline: c.headline, body: c.body, ...(c.cta ? { cta: c.cta } : {}), ...(c.accent ? { accent: c.accent } : {}) }, visual: { strategy: "typographic", prompt: "test" }, claimsToReview: [] })),
} as unknown as CarouselComposition;
const layersOf = (biz: "polar" | "homestory", design: PostDesign | null, photo = false) => buildLayers({
  composition, kit: kit(biz), preset: "auto", evidence: [], design,
  backgrounds: SLIDES.map((_, i) => ({ assetId: photo && i === 0 ? "00000000-0000-0000-0000-000000000001" : null, origin: (photo && i === 0 ? "ai" : null) as LayerInput["backgrounds"][number]["origin"] })),
});
const texts = (l: SlideLayout) => l.elements.filter((e) => e.kind === "text" && !e.hidden);

describe("brand designs", () => {
  it("are deterministic, use the kit's fonts and capitals, and differ between the two brands", () => {
    const hs = brandDna(brand("homestory"), 0, brand("polar")), pl = brandDna(brand("polar"), 0, brand("homestory"));
    expect(brandDna(brand("homestory"), 0, brand("polar")).hash).toBe(hs.hash);
    expect(hs.type.heading.family).toBe("Oswald");
    expect(hs.type.body.family).toBe("Inter");
    expect(hs.type.case).toBe("upper");
    expect(hs.hash).not.toBe(pl.hash);
    expect(distance(hs, pl)).toBeGreaterThan(0);
  });
  it("«Другой вариант» moves to the next variant with another look; «Авто» is the brand default", () => {
    const auto = resolveBrandDesign(DEFAULT_BRAND_DESIGN, brand("polar"), brand("homestory"));
    expect(auto.mode).toBe("unique");
    const next = rerollDesign(auto, brand("polar"), DEFAULT_BRAND_DESIGN, brand("homestory"));
    expect(next.mode === "unique" && next.reroll).toBe(1);
    expect(next.mode === "unique" && auto.mode === "unique" && next.dna.hash !== auto.dna.hash).toBe(true);
    expect(rerollDesign({ mode: "template", template: "steps" }, brand("polar"), { mode: "unique", reroll: 4 }).mode === "unique").toBe(true);
  });
  it("reads stored values tolerantly", () => {
    expect(brandDesignOf({})).toEqual(DEFAULT_BRAND_DESIGN);
    expect(brandDesignOf({ carouselDesign: { mode: "template", template: "steps" } })).toEqual({ mode: "template", template: "steps" });
    expect(brandDesignOf({ carouselDesign: { mode: "template", template: "classic" } })).toEqual(DEFAULT_BRAND_DESIGN);
    expect(readPostDesign(undefined)).toBeNull();
    expect(readPostDesign({ mode: "unique", reroll: 0, dna: { broken: true } })).toEqual({ mode: "style" });
    expect(PICKABLE_TEMPLATES).not.toContain("classic");
  });
  it("a list body becomes one paragraph for the engine", () => {
    expect(designBody("Лён\nБлэкаут\n- Крепление")).toBe("Лён · Блэкаут · Крепление");
    expect(designBody("Одна строка")).toBe("Одна строка");
  });
});

describe("layers in a design", () => {
  const looks: PostDesign[] = [
    resolveBrandDesign(DEFAULT_BRAND_DESIGN, brand("homestory"), brand("polar")),
    ...[1, 2, 3].map((n) => rerollDesign({ mode: "unique", reroll: n - 1, dna: brandDna(brand("polar"), n - 1) }, brand("polar"), DEFAULT_BRAND_DESIGN)),
    ...PICKABLE_TEMPLATES.map((template) => ({ mode: "template" as const, template })),
  ];
  for (const biz of ["homestory", "polar"] as const) {
    for (const look of looks) {
      it(`${biz} / ${look.mode === "template" ? look.template : `unique ${look.mode === "unique" ? look.dna.composition.archetype : ""}`}: same slides, brand colours, measured copy, renders, QA clean`, () => {
        for (const photo of [false, true]) {
          const layers = layersOf(biz, look, photo);
          expect(layers).toHaveLength(SLIDES.length); // a design never adds slides (no end card)
          for (const l of layers) {
            expect(l.design).toEqual(look);
            expect(l.overflow).toBeUndefined();
            for (const e of texts(l.layout)) expect(e.kind === "text" && e.metrics).toBe(true);
            expect(() => layoutToSvg(l.layout)).not.toThrow();
            const errors = checkLayout(l.layout, { fonts: metricsFontResolver, contrast: false }).filter((x) => x.severity === "error");
            expect(errors.map((x) => `${x.code}:${x.id}`)).toEqual([]);
            const headline = l.layout.elements.find((e) => e.id === "headline");
            expect(headline?.kind === "text" && /oswald/iu.test(headline.fontFamily ?? "")).toBe(true);
          }
          const colours = new Set(layers.flatMap((l) => l.layout.elements.flatMap((e) => ("fill" in e && e.fill ? [e.fill.toUpperCase()] : []))));
          expect(PALETTE[biz].some((c) => colours.has(c.toUpperCase()))).toBe(true);
        }
      });
    }
  }
  it("without a design (or `style`) the brand style layout is unchanged", () => {
    const a = layersOf("polar", null), b = layersOf("polar", { mode: "style" });
    expect(a.map((l) => l.layout)).toEqual(b.map((l) => l.layout));
    expect(a[0]!.design).toBeUndefined();
    for (const l of a) for (const e of texts(l.layout)) expect(e.kind === "text" && e.metrics).toBeFalsy();
  });
});

describe("measured text", () => {
  it("metrics follow the real fonts: Oswald is narrower than Inter, an unknown family is measured as the export's default", () => {
    const text = "АУКСТС ŪDENS";
    expect(metricsFont("Oswald, sans-serif", 700)!.measure(text, 100, 0)).toBeLessThan(metricsFont("Inter", 700)!.measure(text, 100, 0));
    expect(metricsFont("Arial", 400)!.measure(text, 50, 0)).toBe(metricsFont("Manrope", 400)!.measure(text, 50, 0));
    expect(metricsFont("gpf-0123abcd", 400)).toBeUndefined();
  });
  it("accent words are drawn as tspans with their mark; wrapping uses the metrics", () => {
    const el = { id: "headline", kind: "text" as const, text: "ШТОРЫ ДЕРЖАТ ТЕПЛО", x: 84, y: 300, fontSize: 90, weight: 700, fill: "#FFFFFF", fontFamily: "Oswald, sans-serif", wrapWidth: 520, maxLines: 3, accentWords: ["тепло"], accentFill: "#C8955A", accentStyle: "underline" as const, metrics: true };
    const svg = layoutToSvg({ version: 1, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: [el] });
    const lines = wrapLines(el.text, 90, 520, (v) => metricsFont("Oswald", 700)!.measure(v, 90, 0));
    expect((svg.match(/<text /gu) ?? []).length).toBe(lines.length);
    expect(svg).toContain(`fill="#C8955A"`);
    expect(svg).toMatch(/<rect [^>]*fill="#C8955A"/u);
  });
});
