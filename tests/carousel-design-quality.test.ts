/**
 * Quality of the designs on typical texts (RU, LV with long words, EN): no design may produce «Слишком мелкий шрифт», copy that does
 * not fit, overlapping texts or a logo under text — for every template, «Стиль бренда» and several re-rolls, for both brands.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db"), brand: typeof import("@/lib/content/carousel/brand"), render: typeof import("@/lib/content/carousel/render"), design: typeof import("@/lib/content/carousel/design"), store: typeof import("@/lib/content/carousel/design-store");
let lint: typeof import("@/lib/content-core/slide-lint"), fm: typeof import("@/lib/content-core/font-metrics");

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  brand = await import("@/lib/content/carousel/brand"); render = await import("@/lib/content/carousel/render"); design = await import("@/lib/content/carousel/design"); store = await import("@/lib/content/carousel/design-store");
  lint = await import("@/lib/content-core/slide-lint"); fm = await import("@/lib/content-core/font-metrics");
});
afterAll(async () => { await dbm.closeDb(); });

type Copy = { headline: string; body: string; kicker?: string; accent?: string; cta?: string };
const TEXTS: Record<string, Copy[]> = {
  ru: [
    { headline: "Тёплый вечер дома", body: "Как создать уют за один вечер", kicker: "Идея", accent: "Тёплый" },
    { headline: "Светонепроницаемые портьеры для спальни", body: "Плотная ткань блэкаут не пропускает свет и защищает сон. Подберём оттенок под интерьер и пошьём точно по размеру окна." },
    { headline: "Приходите к нам", body: "Подберём шторы для вашего дома", cta: "Записаться" },
  ],
  lv: [
    { headline: "Aukstumterapijas ieguvumi veselībai", body: "Regulāras procedūras palīdz atjaunoties pēc slodzes un uzlabo miega kvalitāti.", kicker: "Ieteikums", accent: "veselībai" },
    { headline: "Mājsaimniecības aizkaru iekārtošanas pakalpojumi", body: "Neaizmirstamie iespaidi, apsveikumu kartiņas un vienpadsmitgadnieku svētku sagatavošana — viss vienuviet, ar individuālu pieeju katram pasūtījumam." },
    { headline: "Sirds un asinsvadu sistēmas atveseļošanās", body: "Pierakstieties konsultācijai un uzziniet par aukstuma vannu programmām.", cta: "Pieteikties" },
  ],
  en: [
    { headline: "Cold plunge recovery for busy weeks", body: "Short sessions, clear guidance and a calm space to reset.", kicker: "Guide", cta: "Book now" },
  ],
};

describe("designs on typical texts raise no layout warnings", () => {
  for (const business of ["polar", "homestory"] as const) {
    it(`${business}: every template, the brand style and re-rolls 0–13`, async () => {
      const kit = await brand.getKit(business);
      const other = await store.otherDesignBrand(business), db0 = store.designBrandOf(kit);
      const looks: Array<[string, import("@/lib/content/carousel/design").PostDesign]> = [
        ["style", { mode: "style" }],
        ...design.PICKABLE_TEMPLATES.map((t) => [t, { mode: "template", template: t } as const] as [string, import("@/lib/content/carousel/design").PostDesign]),
        ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((r) => [`unique-${r}`, { mode: "unique", reroll: r, dna: design.brandDna(db0, r, other) } as import("@/lib/content/carousel/design").PostDesign] as [string, import("@/lib/content/carousel/design").PostDesign]),
      ];
      const bad: string[] = [];
      for (const [name, look] of looks) for (const [lang, copies] of Object.entries(TEXTS)) for (const photo of [false, true]) {
        const slides = copies.map((copy, i) => ({ role: i === 0 ? "hook" : i === copies.length - 1 && copy.cta ? "cta" : "benefit", copy: { ...copy, body: copy.body }, visual: { strategy: "typographic", prompt: "Фон бренда" } }));
        const composition = { language: lang, artDirection: "Спокойные тона", slides } as never;
        const layers = render.buildLayers({ composition, kit, preset: "auto" as never, evidence: [], backgrounds: slides.map(() => ({ assetId: photo ? "00000000-0000-4000-8000-000000000001" : null, origin: photo ? "user" : null })), design: look });
        const issues = lint.lintSlideLayouts(layers.map((l) => l.layout), { brandColors: kit.palette, measure: fm.metricsFontResolver as never });
        for (const i of issues) if (["MIN_FONT", "TEXT_OVERFLOW", "TEXT_OVERLAP", "LOGO_OVERLAP"].includes(i.rule)) bad.push(`${name}/${lang}${photo ? "/photo" : ""} слайд ${i.slide}: ${i.rule} ${i.element ?? ""}`);
        layers.forEach((l, k) => { if (l.overflow) bad.push(`${name}/${lang} слайд ${k + 1}: текст сокращён`); });
      }
      expect(bad).toEqual([]);
    }, 120_000);
  }
});
