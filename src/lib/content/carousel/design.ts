/**
 * Carousel designs (ported from Social Assist «carousel-design», 22.11–01.12.2026): which look a carousel's slides are built with.
 * Pure: no DB, no network — the same functions build the layouts on the server and the previews in tests and sample scripts.
 *
 *  - `style`    — GP's brand style pack layout (`buildStyledSlideLayout`, as before; existing carousels keep it).
 *  - `unique`   — the brand's own generated design (DNA engine: 12 archetypes, layout QA, contrast gate). Deterministic in
 *                 (brand, re-roll number), kept away from the other brand's look and from the templates, so HomeStory and
 *                 Polar never look alike. «Авто» = the brand's default (pinned in the kit, else re-roll 0).
 *  - `template` — one of the nine design templates (editorial, steps, aurora…).
 *
 * Colours, fonts and the logo always come from the brand kit (`Kit`): the engine only decides the arrangement. A design never adds
 * slides (no end card); a slide that cannot be composed falls back to a safer variant, then a template, then the house layout.
 */
import { z } from "zod";
import { buildSlideLayoutWithQa, type SlideLayoutResult } from "@/lib/content-core/carousel-design";
import { TEMPLATE_IDS, type TemplateId, type ResolvedDesign } from "@/lib/content-core/carousel-design/ids";
import { templateEntry, enabledTemplates } from "@/lib/content-core/carousel-design/registry";
import { generateDna } from "@/lib/content-core/carousel-design/dna/generate";
import { parseDna } from "@/lib/content-core/carousel-design/dna/schema";
import { dnaHash } from "@/lib/content-core/carousel-design/dna/presets";
import { faceOf, ref } from "@/lib/content-core/carousel-design/dna/typefaces";
import type { Archetype, Dna, StyleTag } from "@/lib/content-core/carousel-design/dna/types";
import type { AutoBrand } from "@/lib/content-core/carousel-design/auto";
import { metricsFontResolver } from "@/lib/content-core/font-metrics";
import { slideLayout, type DefaultLayoutInput, type SlideLayout } from "@/lib/content-core/carousel-layout";
import type { StylePack } from "@/lib/content/style-pack";
import { listItems } from "@/lib/content-core/carousel-styled-layout";

/** A list body (one item per line) as one paragraph for the design engine (it sets paragraphs): items joined with a middle dot. */
export function designBody(body: string): string {
  const items = listItems(body);
  return items.length >= 2 ? items.join(" · ") : body.replace(/\s*\n\s*/gu, " ").trim();
}

/** Templates a person can pick (classic = the house layout, offered as «Стиль бренда» instead). */
export const PICKABLE_TEMPLATES = TEMPLATE_IDS.filter((id) => id !== "classic" && templateEntry(id)?.enabled) as Exclude<TemplateId, "classic">[];
const pickable = z.enum(PICKABLE_TEMPLATES as [Exclude<TemplateId, "classic">, ...Exclude<TemplateId, "classic">[]]);

/** The look stored with a carousel (on every layer of a version). A `unique` look keeps its DNA snapshot: a later engine change never restyles an existing carousel. */
export const postDesign = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("style") }).strict(),
  z.object({ mode: z.literal("unique"), reroll: z.number().int().min(0).max(999), dna: z.custom<Dna>((v) => Boolean(v) && typeof v === "object" && !Array.isArray(v)) }).strict(),
  z.object({ mode: z.literal("template"), template: pickable }).strict(),
]);
export type PostDesign = z.infer<typeof postDesign>;

/** The brand's default look (`brand.kit_assets.carouselDesign`): what «Авто» and new carousels use. Absent = the brand's own design, re-roll 0. */
export const brandDesign = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("style") }).strict(),
  z.object({ mode: z.literal("unique"), reroll: z.number().int().min(0).max(999) }).strict(),
  z.object({ mode: z.literal("template"), template: pickable }).strict(),
  /** One of «Мои стили» chosen for every next carousel (SA «Использовать для следующих каруселей»). */
  z.object({ mode: z.literal("saved"), hash: z.string().regex(/^[0-9a-z]{4,40}$/u) }).strict(),
]);
export type BrandDesign = z.infer<typeof brandDesign>;
export const DEFAULT_BRAND_DESIGN: BrandDesign = { mode: "unique", reroll: 0 };
export function brandDesignOf(kitAssets: unknown): BrandDesign {
  const raw = (kitAssets as { carouselDesign?: unknown } | null)?.carouselDesign;
  const parsed = brandDesign.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_BRAND_DESIGN;
}

/**
 * «Мои стили» (SA carousel-dna-actions saveStyle): a look the person saved under a name, kept as a DNA snapshot in
 * `brand.kit_assets.carouselStyles` (at most `STYLES_MAX`). Choosing one builds that exact look again.
 */
export type SavedStyle = { hash: string; name: string; at: string; dna: Dna };
export const STYLES_MAX = 12;
export const STYLE_NAME_MAX = 60;
/** SA `STYLE_MAX`: the style description that guides every next own look («Опишите стиль»). */
export const STYLE_TEXT_MAX = 200;
export const cleanStyleName = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, STYLE_NAME_MAX);
export const normaliseStyleText = (text: string) => text.replace(/[\u0000-\u001f\u007f]+/gu, " ").replace(/\s+/gu, " ").trim().slice(0, STYLE_TEXT_MAX);

/** The saved styles of a brand, read tolerantly (a broken entry is dropped, never a crash). */
export function savedStylesOf(kitAssets: unknown): SavedStyle[] {
  const raw = (kitAssets as { carouselStyles?: unknown } | null)?.carouselStyles;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x): SavedStyle[] => {
    const v = x as Partial<SavedStyle> | null;
    if (!v || typeof v.hash !== "string" || !v.dna || typeof v.dna !== "object") return [];
    try { return [{ hash: v.hash, name: typeof v.name === "string" ? v.name : "", at: typeof v.at === "string" ? v.at : "", dna: parseDna(v.dna).dna }]; } catch { return []; }
  }).slice(0, STYLES_MAX);
}
export const styleTextOf = (kitAssets: unknown) => { const v = (kitAssets as { carouselStyleText?: unknown } | null)?.carouselStyleText; return typeof v === "string" ? normaliseStyleText(v) : ""; };

/** What the design engine needs to know about a brand (only the brand's own kit: never another brand's). */
export type DesignBrand = {
  business: string; name: string; palette: string[]; style: StylePack; hasLogo: boolean; websiteUrl?: string | null; nicheKeywords?: string[];
  /** «Мои стили» of this brand. */
  styles?: SavedStyle[];
  /** The person's style description: every next own look follows it (SA `brief` of the DNA generator). */
  styleText?: string;
};

/** Style words the brand's style pack implies (the DNA generator's mood): caps → bold, decor → its mood, serif headings → editorial. */
export function packTags(style: StylePack): StyleTag[] {
  const c = style.carousel, tags = new Set<StyleTag>();
  if (c.caps) tags.add("bold");
  const decor: Record<string, StyleTag[]> = { glow: ["techno", "soft"], orbs: ["playful"], rule: ["editorial", "minimal"], frame: ["editorial", "warm"], none: ["minimal"] };
  for (const t of decor[c.decor] ?? []) tags.add(t);
  const kind = faceOf(style.fonts.heading)?.kind;
  if (kind === "serif") tags.add("editorial");
  if (kind === "display") tags.add("rugged");
  if (c.align === "center") tags.add("luxury");
  return [...tags];
}

export function autoBrandOf(b: DesignBrand): AutoBrand {
  // Stable inputs only (name, niche words, colours, fonts): rewriting the «about» text never restyles the brand.
  return { brandId: b.business, name: b.name, keywords: b.nicheKeywords ?? [], website: b.websiteUrl ?? null, colors: b.palette, headingFont: b.style.fonts.heading, hasLogo: b.hasLogo };
}

/** The brand kit's fonts and capitals written into a DNA (the engine draws with the kit's fonts; this keeps the stored look honest). */
export function withBrandType(dna: Dna, style: StylePack): Dna {
  const heading = faceOf(style.fonts.heading), body = faceOf(style.fonts.body);
  const caseMode = style.carousel.caps ? "upper" as const : "sentence" as const;
  const type = {
    ...dna.type,
    heading: heading ? ref(heading.family, 700) : dna.type.heading,
    body: body ? ref(body.family, 400) : dna.type.body,
    case: caseMode,
    tracking: heading ? (caseMode === "upper" ? heading.trackUpper : heading.trackMixed) : dna.type.tracking,
  };
  delete (type as { accent?: unknown }).accent;
  const next = { ...dna, type };
  return { ...next, hash: dnaHash(next) };
}

const base0 = (b: DesignBrand) => generateDna(autoBrandOf(b), { tags: packTags(b.style), reroll: 0, brief: b.styleText ?? "" });

/**
 * The brand's own design for a re-roll number. Kept apart from the other brand's look (its re-roll 0) and from this brand's
 * previous few looks, so «Другой вариант» always gives a visibly different arrangement.
 */
export function brandDna(b: DesignBrand, reroll: number, other?: DesignBrand | null): Dna {
  const tags = packTags(b.style);
  const others: Dna[] = [];
  if (other && other.business !== b.business) others.push(base0(other));
  const brief = b.styleText ?? "";
  for (let r = Math.max(0, reroll - 4); r < reroll; r++) others.push(generateDna(autoBrandOf(b), { tags, reroll: r, brief }));
  return withBrandType(generateDna(autoBrandOf(b), { tags, reroll, others, brief }), b.style);
}

/** The look a brand default stands for (a DNA snapshot for `unique`). */
export function resolveBrandDesign(choice: BrandDesign, b: DesignBrand, other?: DesignBrand | null): PostDesign {
  if (choice.mode === "unique") return { mode: "unique", reroll: choice.reroll, dna: brandDna(b, choice.reroll, other) };
  if (choice.mode === "saved") {
    const saved = b.styles?.find((x) => x.hash === choice.hash);
    // a saved style deleted since: the brand's own design takes over (SA: «Уникальный» becomes the choice)
    return saved ? { mode: "unique", reroll: 0, dna: saved.dna } : { mode: "unique", reroll: 0, dna: brandDna(b, 0, other) };
  }
  return choice;
}

/** «Другой вариант»: the next re-roll of the brand's own design (from a template or the style layout: one past the brand's default). */
export function rerollDesign(current: PostDesign | null | undefined, b: DesignBrand, brandDefault: BrandDesign, other?: DesignBrand | null): PostDesign {
  const from = current?.mode === "unique" ? current.reroll : brandDefault.mode === "unique" ? brandDefault.reroll : 0;
  // (a saved style counts as re-roll 0: «Другой вариант» from it is the brand's next own look)
  const reroll = Math.min(999, from + 1);
  return { mode: "unique", reroll, dna: brandDna(b, reroll, other) };
}

export const ARCHETYPE_OF = (d: PostDesign | null | undefined): Archetype | null => (d?.mode === "unique" ? (d.dna as Dna).composition?.archetype ?? null : null);

/** The layout input of a slide for the design engine (the house input + the kit's fonts and capitals, measured with real font widths). */
export type DesignSlideInput = Omit<DefaultLayoutInput, "fonts" | "headingFont" | "bodyFont" | "caps">;

function resolved(design: PostDesign): ResolvedDesign | undefined {
  if (design.mode === "template") return { template: design.template };
  if (design.mode === "unique") return { template: "unique", dna: design.dna };
  return undefined;
}

/** Every text measured with the bundled metrics (the QA measured it so): the renderer and the editor then wrap it identically. */
const measured = (layout: SlideLayout): SlideLayout => slideLayout.parse({ ...layout, elements: layout.elements.map((e) => (e.kind === "text" ? { ...e, metrics: true } : e)) });

/**
 * One slide in a design. Throws only when the copy cannot be set even by the house layout (the caller shortens it).
 * `safe` asks for the DNA's safe variant (opaque plate behind the copy) — used by the pixel gate.
 */
export function designSlideLayout(input: DesignSlideInput, design: Exclude<PostDesign, { mode: "style" }>, style: StylePack, options: { safe?: boolean } = {}): SlideLayoutResult {
  const r = resolved(design)!;
  const withSafe = r.template === "unique" && options.safe ? { ...r, safe: true } : r;
  const out = buildSlideLayoutWithQa({
    ...input, fonts: metricsFontResolver, headingFont: `${style.fonts.heading}, sans-serif`, bodyFont: `${style.fonts.body}, sans-serif`, caps: style.carousel.caps,
    design: withSafe,
  });
  return { layout: measured(out.layout), qa: out.qa };
}

/** Alternatives for the pixel gate, safest first: the DNA's safe variant, then the house layout (no template from another look). */
export function saferLayouts(input: DesignSlideInput, design: Exclude<PostDesign, { mode: "style" }>, style: StylePack): Array<() => SlideLayout | null> {
  const list: Array<() => SlideLayout | null> = [];
  if (design.mode === "unique") list.push(() => designSlideLayout(input, design, style, { safe: true }).layout);
  return list;
}

/** A stored design read tolerantly (a broken DNA becomes the brand style: an old carousel never fails to rebuild). */
export function readPostDesign(raw: unknown): PostDesign | null {
  const p = postDesign.safeParse(raw);
  if (!p.success) return null;
  if (p.data.mode === "unique") { try { return { ...p.data, dna: parseDna(p.data.dna).dna }; } catch { return { mode: "style" }; } }
  return p.data;
}

export const designTemplates = () => enabledTemplates().filter((t) => t.id !== "classic");
