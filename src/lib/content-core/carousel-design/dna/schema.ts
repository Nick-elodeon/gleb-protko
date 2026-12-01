import { z } from 'zod';
import { dnaHash } from './presets';
import { faceOf } from './typefaces';
import {
  ACCENT_MODES, ALIGNS, ARCHETYPES, CASES, CTA_STYLES, DNA_VERSION, FOCALS, FOOTERS, GLYPHS, HARMONIES, HEADLINE_CLASSES, INVERT_EVERY, LOGO_PLACES, MARGINS, MOTIF_KINDS,
  MOTIF_PLACEMENTS, MOTIF_SCALES, NUMBERINGS, NUMERAL_STYLES, PANORAMAS, PHOTO_DIRECTIONS, PHOTO_GRADES, PHOTO_WINDOWS, RADII, RHYTHMS, SCHEMES, SCRIMS, SHADOWS, SHAPE_FAMILIES,
  SIGNAL_BUDGETS, SIGNATURES, STROKES, STYLE_TAGS, SWIPE_CUES, TEXTURES, TEXT_SHAPES, type Dna,
} from './types';

const lit = <T extends readonly (string | number)[]>(values: T) => z.union(values.map(value => z.literal(value)) as unknown as [z.ZodLiteral<string | number>, z.ZodLiteral<string | number>, ...Array<z.ZodLiteral<string | number>>]);
const family = z.object({ family: z.string().min(1).max(60), weight: z.union([z.literal(400), z.literal(700)]), source: z.enum(['bundled', 'brand']) }).strict();

/** The strict twin of the `Dna` type: every field a closed enum or a clamped number, nothing else accepted. */
export const dnaSchema = z.object({
  v: z.literal(DNA_VERSION),
  seed: z.string().regex(/^[0-9a-f]{8}$/u),
  hash: z.string().max(40),
  source: z.enum(['llm', 'seeded', 'preset']),
  intent: z.object({ tags: z.array(z.enum(STYLE_TAGS)).max(6), words: z.array(z.string().max(40)).max(3), note: z.string().max(160) }).strict(),
  composition: z.object({
    archetype: z.enum(ARCHETYPES), mirror: z.boolean(), margin: lit(MARGINS), align: z.enum(ALIGNS), focal: z.enum(FOCALS),
    textMass: z.number().min(0.28).max(0.62), textShape: z.enum(TEXT_SHAPES), rhythm: z.enum(RHYTHMS), panorama: z.enum(PANORAMAS),
  }).strict(),
  type: z.object({
    heading: family, body: family, accent: family.optional(), headlineClass: z.enum(HEADLINE_CLASSES), case: z.enum(CASES),
    tracking: z.number().min(-3).max(8), leading: z.number().min(0.9).max(1.25), accentStyle: z.enum(ACCENT_MODES), numeralStyle: z.enum(NUMERAL_STYLES),
  }).strict(),
  color: z.object({ scheme: z.enum(SCHEMES), harmony: z.enum(HARMONIES), surfaceL: z.number().min(0.12).max(0.97), signalBudget: lit(SIGNAL_BUDGETS), invertEvery: lit(INVERT_EVERY) }).strict(),
  shape: z.object({ family: z.enum(SHAPE_FAMILIES), radius: lit(RADII), stroke: lit(STROKES), shadow: z.enum(SHADOWS) }).strict(),
  motif: z.object({
    kind: z.enum(MOTIF_KINDS), glyph: z.enum(GLYPHS).optional(), density: z.union([z.literal(1), z.literal(2), z.literal(3)]), scale: z.enum(MOTIF_SCALES),
    placement: z.enum(MOTIF_PLACEMENTS), texture: z.enum(TEXTURES), textureOpacity: z.number().min(0.02).max(0.09),
  }).strict(),
  photo: z.object({
    window: z.enum(PHOTO_WINDOWS), grade: z.enum(PHOTO_GRADES), scrim: z.enum(SCRIMS), zoom: z.number().min(1).max(1.6),
    focus: z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict(), direction: z.enum(PHOTO_DIRECTIONS),
  }).strict(),
  chrome: z.object({ numbering: z.enum(NUMBERINGS), swipeCue: z.enum(SWIPE_CUES), cta: z.enum(CTA_STYLES), footer: z.enum(FOOTERS), logo: z.enum(LOGO_PLACES) }).strict(),
  signature: z.enum(SIGNATURES),
}).strict();

export type DnaIssue = { path: string; message: string };

/**
 * G0: pair compatibility. Returns the DNA with invalid pairs snapped to the nearest valid value, and what was changed.
 * (Strict enum and range checks are the zod schema's job; this layer only knows which combinations look wrong.)
 */
export function snapDna(input: Dna): { dna: Dna; snapped: DnaIssue[] } {
  const dna: Dna = JSON.parse(JSON.stringify(input));
  const snapped: DnaIssue[] = [];
  const set = <T,>(path: string, message: string, apply: () => void) => { apply(); snapped.push({ path, message }); void (0 as unknown as T); };
  // Fonts must exist; an unknown family falls back to a safe pair.
  if (!faceOf(dna.type.heading.family)) set('type.heading', 'unknown family', () => { dna.type.heading = { family: 'Montserrat', weight: 700, source: 'bundled' }; });
  if (!faceOf(dna.type.body.family)) set('type.body', 'unknown family', () => { dna.type.body = { family: 'Inter', weight: 400, source: 'bundled' }; });
  if (dna.type.heading.family === dna.type.body.family && faceOf(dna.type.heading.family)?.kind !== 'sans' && faceOf(dna.type.heading.family)?.kind !== 'mono') set('type.body', 'heading and body must not be the same display face', () => { dna.type.body = { family: 'Inter', weight: 400, source: 'bundled' }; });
  const shapeRadius: Record<string, number[]> = { sharp: [0], technical: [0, 8], geometric: [0, 8, 20], soft: [20, 36], pill: [999], arched: [20, 36], organic: [36, 20] };
  if (!shapeRadius[dna.shape.family].includes(dna.shape.radius)) set('shape.radius', `${dna.shape.family} shape needs radius ${shapeRadius[dna.shape.family][0]}`, () => { dna.shape.radius = shapeRadius[dna.shape.family][0] as Dna['shape']['radius']; });
  if (dna.signature === 'marker-highlight' && dna.type.accentStyle !== 'highlight') set('type.accentStyle', 'marker signature needs a highlight', () => { dna.type.accentStyle = 'highlight'; });
  if (dna.signature === 'squiggle-underline' && dna.type.accentStyle !== 'squiggle') set('type.accentStyle', 'squiggle signature needs a squiggle', () => { dna.type.accentStyle = 'squiggle'; });
  if (dna.signature === 'outlined-numerals' && dna.type.numeralStyle !== 'outline') set('type.numeralStyle', 'outlined numerals signature', () => { dna.type.numeralStyle = 'outline'; });
  if (dna.type.accentStyle === 'highlight' && dna.type.tracking > 5) set('type.tracking', 'a marker block needs tight tracking', () => { dna.type.tracking = 3; });
  if (dna.color.scheme === 'signal-field' && dna.color.signalBudget < 0.3) set('color.signalBudget', 'a signal field fills at least 30 %', () => { dna.color.signalBudget = 0.3; });
  if (dna.photo.grade === 'duotone' && dna.photo.scrim === 'none') set('photo.scrim', 'duotone needs a scrim', () => { dna.photo.scrim = 'bottom-gradient'; });
  if (dna.motif.kind === 'glyph' && !dna.motif.glyph) set('motif.glyph', 'glyph motif needs a glyph', () => { dna.motif.glyph = 'burst'; });
  if (dna.motif.kind !== 'glyph' && dna.motif.glyph) set('motif.glyph', 'glyph only with the glyph motif', () => { delete dna.motif.glyph; });
  if (dna.shape.shadow === 'glass' && (dna.color.scheme === 'paper' || dna.color.scheme === 'mono-tonal')) set('shape.shadow', 'glass needs a dark scheme', () => { dna.shape.shadow = 'soft'; });
  if (dna.chrome.numbering === 'ghost-numeral' && dna.composition.archetype === 'giant-numeral') set('chrome.numbering', 'the giant numeral is the numbering', () => { dna.chrome.numbering = 'counter'; });
  dna.hash = dnaHash(dna);
  return { dna, snapped };
}

/** Parses untrusted DNA (from the LLM or storage): strict schema first, then snap. Throws on a schema violation. */
export function parseDna(value: unknown): { dna: Dna; snapped: DnaIssue[] } {
  const parsed = dnaSchema.parse(value) as unknown as Dna;
  return snapDna(parsed);
}
