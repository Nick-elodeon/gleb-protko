import { z } from 'zod';
import type { Dna } from './dna/types';

/** Every design template the product knows. Only the ones marked `enabled` in the registry can be chosen. */
export const TEMPLATE_IDS = ['classic', 'editorial', 'split-panel', 'float-card', 'minimal', 'pop', 'gallery-frame', 'steps', 'dark-premium', 'aurora'] as const;
export const templateId = z.enum(TEMPLATE_IDS);
export type TemplateId = z.infer<typeof templateId>;

export const PALETTE_IDS = ['orange-zest', 'lime-fizz', 'watermelon', 'mango', 'berry-pop', 'blueberry', 'lagoon', 'electric-ink', 'noir-gold', 'sage-cream'] as const;
export const paletteId = z.enum(PALETTE_IDS);
export type PaletteId = z.infer<typeof paletteId>;

/** The design of a template look: the template, and a curated palette only when the colour mode is "juicy". */
const templateDesign = z.object({ template: templateId, palette: paletteId.optional() }).strict();
/**
 * The «Уникальный» look: a snapshot of the brand's frozen design DNA taken when the carousel was queued (a later re-roll never
 * changes a carousel that already exists). `fallback` is the best-matching template used when a slide cannot be composed.
 * The DNA is only checked for shape here; the strict schema runs where it is used (`parseDna`), so this file stays free of the DNA engine.
 */
export const UNIQUE_TEMPLATE = 'unique' as const;
const uniqueDesign = z.object({ template: z.literal(UNIQUE_TEMPLATE), dna: z.custom<Dna>(value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)), fallback: templateId.optional(), /** Set by the pixel gate to ask for the DNA's own safe variant; never stored. */ safe: z.boolean().optional() }).strict();
export const resolvedDesign = z.union([templateDesign, uniqueDesign]);
export type TemplateDesign = z.infer<typeof templateDesign>;
export type ResolvedDesign = z.infer<typeof resolvedDesign>;
export type UniqueDesign = Extract<ResolvedDesign, { template: typeof UNIQUE_TEMPLATE }>;
export const isUniqueDesign = (design: ResolvedDesign | undefined): design is UniqueDesign => design?.template === UNIQUE_TEMPLATE;

/**
 * What a generation request may carry: a template (or 'auto') and, optionally, a curated palette ('brand' or absent = the brand's own colours).
 * Strict so a typo is rejected instead of silently ignored. Enabled-ness is not checked here (the registry lives server-side of the schema):
 * a disabled or unknown-to-the-registry template resolves to the classic look.
 */
export const designChoice = z.object({
  template: z.union([templateId, z.literal('auto'), z.literal(UNIQUE_TEMPLATE)]),
  palette: z.union([z.literal('brand'), paletteId]).optional(),
}).strict();
export type DesignChoice = z.infer<typeof designChoice>;

/** A choice that is not 'auto' as the stored value; `undefined` for 'auto' (it needs the brand) or for classic (no field = today's look). */
export function explicitDesign(choice: DesignChoice | undefined): ResolvedDesign | undefined {
  if (!choice || choice.template === 'auto' || choice.template === UNIQUE_TEMPLATE) return undefined;
  if (choice.template === 'classic') return undefined;
  const palette = choice.palette && choice.palette !== 'brand' ? choice.palette : undefined;
  return { template: choice.template, ...(palette ? { palette } : {}) };
}

/** S = slide on its own surface (no photo), P = photo behind the copy, C = product card. */
export type SlideKind = 'S' | 'P' | 'C';
export type SlidePosition = 'cover' | 'middle' | 'closing';
