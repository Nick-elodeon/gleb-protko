/**
 * «Дизайн» gallery previews (SA carousel-design/gallery.ts previewLayout/uniqueLayout): every look the person can pick, laid out by the
 * SAME `buildLayers` that builds a real carousel, in the brand's colours, fonts and logo, for the chosen slide format, with and
 * without a photo. Pure layout work: no provider, no AI, no pictures are made. The browser draws the layouts with `layoutToSvg`
 * (same as the layer editor) over a neutral photo stand-in.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isPublicMediaKey } from "@/lib/files/keys";
import type { Business } from "@/lib/db/schema";
import type { SlideLayout } from "@/lib/content-core/carousel-layout";
import type { CarouselComposition } from "@/lib/content-core";
import { getKit, type Kit } from "./brand";
import { buildLayers } from "./render";
import { designBrandOf, otherDesignBrand } from "./design-store";
import { brandDna, resolveBrandDesign, PICKABLE_TEMPLATES, ARCHETYPE_OF, type PostDesign } from "./design";
import { templateEntry } from "@/lib/content-core/carousel-design/registry";
import type { Dna } from "@/lib/content-core/carousel-design/dna/types";
import type { CanvasFormat } from "./format";
import { BUNDLED_FONTS } from "@/lib/content/editor/fonts-catalog";
import { listBrandFonts } from "@/lib/content/editor/font-store";

export type PreviewKind = "P" | "S";
export type PreviewSlide = "cover" | "middle" | "closing";
type Copy = { headline: string; accent: string; body: string; cta: string };
type Lang = "ru" | "lv" | "en";

/** SA gallery sample copy (cover from SAMPLE, middle/closing from UNIQUE_SAMPLE), in the carousel's language. */
const SAMPLE: Record<Lang, Record<PreviewSlide, Copy>> = {
  ru: {
    cover: { headline: "Свет, который продаёт", accent: "продаёт", body: "Правильный свет витрины заметно увеличивает продажи уже в первый месяц.", cta: "Написать нам" },
    middle: { headline: "Почему это работает", accent: "работает", body: "Один понятный шаг за другим: от идеи до результата за неделю.", cta: "" },
    closing: { headline: "Начнём вместе?", accent: "вместе", body: "Напишите нам, и мы ответим в течение дня.", cta: "Написать нам" },
  },
  lv: {
    cover: { headline: "Gaisma, kas pārdod", accent: "pārdod", body: "Pareizs veikala apgaismojums ņemami palielina pārdošanu jau pirmajā mēnesī.", cta: "Rakstīt mums" },
    middle: { headline: "Kāpēc tas strādā", accent: "strādā", body: "Viens skaidrs solis pēc otra: no idejas līdz rezultātam nedēļas laikā.", cta: "" },
    closing: { headline: "Sāksim kopā?", accent: "kopā", body: "Uzrakstiet mums, un mēs atbildēsim dienas laikā.", cta: "Rakstīt mums" },
  },
  en: {
    cover: { headline: "Content that sells", accent: "sells", body: "Plan a month of posts in minutes and keep every slide on brand.", cta: "Start free" },
    middle: { headline: "Why it works", accent: "works", body: "One clear step after another, from the idea to the result in a week.", cta: "" },
    closing: { headline: "Ready to start?", accent: "start", body: "Message us and we will reply within a day.", cta: "Start free" },
  },
};

/** SA sampleCopy: the first sentence of the request (6–38 characters, no link) becomes the cover headline. */
export function sampleCopy(lang: Lang, request = "", own?: { headline: string; body?: string; accent?: string }): Record<PreviewSlide, Copy> {
  const base = SAMPLE[lang];
  if (own?.headline?.trim()) return { ...base, cover: { ...base.cover, headline: own.headline.trim(), body: own.body ?? "", accent: own.accent ?? "" } };
  const first = request.trim().split(/[.!?\n]/u)[0]?.trim() ?? "";
  if (first.length < 6 || first.length > 38 || /https?:\/\//iu.test(first)) return base;
  const accent = [...first.split(/\s+/u)].sort((a, b) => b.length - a.length)[0]!.replace(/[^\p{L}\p{N}-]/gu, "");
  return { ...base, cover: { ...base.cover, headline: first, accent: accent || base.cover.accent } };
}

const ROLE: Record<PreviewSlide, string> = { cover: "hook", middle: "benefit", closing: "cta" };
const SLIDES: PreviewSlide[] = ["cover", "middle", "closing"];

/** A stand-in composition of 5 slides (cover = 1, middle = 3, closing = 5), so roles, counters and the last-slide contacts are as in a real carousel. */
function sampleComposition(copy: Record<PreviewSlide, Copy>, lang: Lang, kind: PreviewKind): CarouselComposition {
  const slide = (n: number, name: PreviewSlide) => ({
    number: n, role: ROLE[name], copy: { headline: copy[name].headline, body: copy[name].body, ...(copy[name].accent ? { accent: copy[name].accent } : {}), ...(name === "closing" && copy.closing.cta ? { cta: copy.closing.cta } : {}) },
    visual: { strategy: kind === "P" && name !== "closing" ? "generated-context" : "typographic", prompt: name, depictsExactProduct: false }, claimsToReview: [],
  });
  return { language: lang, artDirection: "", slides: [slide(1, "cover"), slide(2, "middle"), slide(3, "middle"), slide(4, "middle"), slide(5, "closing")] } as unknown as CarouselComposition;
}

/** The three preview slides (cover, middle, closing) of one look, both kinds. A look that cannot be built is dropped (the tile shows a skeleton). */
function lookSlides(kit: Kit, design: PostDesign, format: CanvasFormat, copy: Record<PreviewSlide, Copy>, lang: Lang, only?: PreviewSlide[]): Record<PreviewKind, Partial<Record<PreviewSlide, SlideLayout>>> {
  const out: Record<PreviewKind, Partial<Record<PreviewSlide, SlideLayout>>> = { P: {}, S: {} };
  for (const kind of ["P", "S"] as const) {
    const composition = sampleComposition(copy, lang, kind);
    const backgrounds = composition.slides.map((s) => (s.visual.strategy === "typographic" ? { assetId: null, origin: null } : { assetId: "stand-in", origin: "ai" as const }));
    try {
      const layers = buildLayers({ composition, kit, preset: "auto", evidence: [], backgrounds, design, format });
      const pick: Record<PreviewSlide, number> = { cover: 0, middle: 2, closing: 4 };
      for (const name of only ?? SLIDES) out[kind][name] = layers[pick[name]]!.layout;
    } catch { /* this look cannot set the sample copy: no preview */ }
  }
  return out;
}

export type GalleryLook = { key: string; name: string; hint?: string; slides: Record<PreviewKind, Partial<Record<PreviewSlide, SlideLayout>>> };
export type GalleryView = {
  business: Business; format: CanvasFormat; language: Lang;
  brand: { name: string; palette: string[]; heading: string; body: string; logoUrl: string | null; logoKey: string | null };
  /** «Уникальный»: the brand's own design as a three-slide sample; `auto` = the brand's default look for new carousels. */
  unique: GalleryLook; auto: { key: string; name: string };
  style: GalleryLook; templates: GalleryLook[]; saved: (GalleryLook & { hash: string; at: string })[];
  styleText: string; stylesMax: number;
  /** @font-face rules of the bundled and the brand's own fonts (the same files the layer editor and the renderer use). */
  faces: string;
  /** With a post: its look (key of the selected tile) and its own DNA («Стиль этой карусели»). */
  current?: { key: string; unique: boolean; dna?: Dna; reroll?: number; archetype?: string | null; savedHash?: string | null };
};

/** Key of the tile a look stands for: `unique` (own design, any re-roll), `style`, a template id, or `saved:<hash>`. */
export function lookKey(design: PostDesign | null, saved: { hash: string; dna: Dna }[]): string {
  if (!design || design.mode === "style") return "style";
  if (design.mode === "template") return design.template;
  const match = saved.find((s) => s.dna.hash === (design.dna as Dna).hash);
  return match ? `saved:${match.hash}` : "unique";
}

export async function galleryView(input: { business: Business; format: CanvasFormat; language?: Lang; request?: string; cover?: { headline: string; body?: string; accent?: string }; current?: PostDesign | null; logoUrl?: string | null }): Promise<GalleryView> {
  const kit = await getKit(input.business);
  const lang: Lang = input.language ?? kit.locale;
  const copy = sampleCopy(lang, input.request, input.cover);
  const brand = designBrandOf(kit), other = await otherDesignBrand(input.business);
  const saved = kit.carouselStyles ?? [];
  // «Уникальный»: the carousel's own look when it has one, else what the brand's next carousel gets (its default own look).
  const auto = resolveBrandDesign(kit.carouselDesign, brand, other);
  const ownLook: PostDesign = input.current?.mode === "unique" ? input.current : auto.mode === "unique" ? auto : { mode: "unique", reroll: 0, dna: brandDna(brand, 0, other) };
  const autoName = kit.carouselDesign.mode === "saved" ? saved.find((s) => s.hash === (kit.carouselDesign as { hash: string }).hash)?.name ?? "" : kit.carouselDesign.mode === "template" ? templateEntry(kit.carouselDesign.template)?.name.ru ?? "" : kit.carouselDesign.mode === "style" ? "style" : "unique";
  const covers: PreviewSlide[] = ["cover"];
  return {
    business: input.business, format: input.format, language: lang,
    brand: { name: kit.name, palette: kit.palette, heading: kit.style.fonts.heading, body: kit.style.fonts.body, logoUrl: input.logoUrl ?? null, logoKey: kit.logoAssetId ? kit.logoAssetId.replace(/-/gu, "") : null },
    unique: { key: "unique", name: "unique", slides: lookSlides(kit, ownLook, input.format, copy, lang) },
    auto: { key: kit.carouselDesign.mode === "saved" ? `saved:${kit.carouselDesign.hash}` : kit.carouselDesign.mode === "template" ? kit.carouselDesign.template : kit.carouselDesign.mode, name: autoName },
    style: { key: "style", name: "style", slides: lookSlides(kit, { mode: "style" }, input.format, copy, lang, covers) },
    templates: PICKABLE_TEMPLATES.map((id) => ({ key: id, name: id, slides: lookSlides(kit, { mode: "template", template: id }, input.format, copy, lang, covers) })),
    saved: saved.map((s) => ({ key: `saved:${s.hash}`, hash: s.hash, at: s.at, name: s.name, slides: lookSlides(kit, { mode: "unique", reroll: 0, dna: s.dna }, input.format, copy, lang, covers) })),
    styleText: kit.carouselStyleText ?? "", stylesMax: 12, faces: await fontFaces(input.business),
    ...(input.current !== undefined ? { current: {
      key: lookKey(input.current, saved), unique: input.current?.mode === "unique",
      ...(input.current?.mode === "unique" ? { dna: input.current.dna as Dna, reroll: input.current.reroll, archetype: ARCHETYPE_OF(input.current) } : {}),
      savedHash: input.current?.mode === "unique" ? saved.find((s) => s.dna.hash === (input.current as { dna: Dna }).dna.hash)?.hash ?? null : null,
    } } : {}),
  };
}

/** «Стиль этой карусели» → «Доработать»: variants of the carousel's own look, laid out on its own cover (SA refineVariants, drawn the same way). */
export async function variantLooks(business: Business, dnas: Dna[], format: CanvasFormat, language: Lang, cover?: { headline: string; body?: string; accent?: string }): Promise<GalleryLook[]> {
  const kit = await getKit(business);
  const copy = sampleCopy(language, "", cover);
  return dnas.map((dna) => ({ key: dna.hash, name: dna.hash, slides: lookSlides(kit, { mode: "unique", reroll: 0, dna }, format, copy, language, ["cover"]) }));
}

/** The layer editor's `faces()`: bundled fonts by family, the brand's own by alias. */
export async function fontFaces(business: Business): Promise<string> {
  const bundled = BUNDLED_FONTS.map((f) => [400, 700].map((w) => `@font-face{font-family:'${f.family}';font-weight:${w};font-display:swap;src:url(/api/content/editor/fonts/file?dir=${f.dir}&w=${w})}`).join("")).join("");
  const own = (await listBrandFonts(business).catch(() => [])).map((f) => `@font-face{font-family:'${f.alias}';font-weight:${f.weight >= 600 ? 700 : 400};font-style:${f.italic ? "italic" : "normal"};font-display:swap;src:url(/api/content/editor/fonts/file?brand=${f.id}&business=${business})}`).join("");
  return bundled + own;
}

/** The brand logo as a URL the browser may load (public media only); previews draw it where the real slide has it. */
export async function logoUrlOf(business: Business): Promise<string | null> {
  const kit = await getKit(business);
  if (!kit.logoAssetId) return null;
  const [a] = await db().select({ key: schema.assets.storageKey }).from(schema.assets).where(eq(schema.assets.id, kit.logoAssetId));
  return a && isPublicMediaKey(a.key) ? `/api/files/${a.key}` : null;
}
