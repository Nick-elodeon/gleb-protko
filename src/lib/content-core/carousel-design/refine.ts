import { dnaHash } from './dna/presets';
import { snapDna } from './dna/schema';
import { fnv1a, Rng, seedNumber } from './dna/seed';
import { BODY_PARTNERS, FACES, faceOf, ref, type Face } from './dna/typefaces';
import { ARCHETYPES, CTA_STYLES, GLYPHS, MARGINS, MOTIF_KINDS, NUMBERINGS, PHOTO_GRADES, PANORAMAS, RHYTHMS, SCHEMES, SHAPE_FAMILIES, SIGNATURES, TEXTURES, type Dna } from './dna/types';
import { distance } from './dna/vector';

/**
 * «Доработать»: two or three variants of one style, made by changing only the axes the person asked for and keeping the rest.
 * Pure and free (no provider call): the same style, text and chips always give the same variants, so previews can be drawn in the
 * browser and the chosen DNA is checked again by the strict schema where it is saved or applied.
 */
export const REFINE_AXES = ['colors', 'font', 'layout', 'photo'] as const;
export type RefineAxis = (typeof REFINE_AXES)[number];
export const REFINE_COUNT = 3;

type Tweak = (dna: Dna, pick: number, rng: Rng, axes: ReadonlySet<RefineAxis>) => void;
const cycle = <T,>(items: readonly T[], pick: number, rng: Rng, current?: T): T => {
  const pool = items.filter(item => item !== current);
  return pool[(pick + Math.floor(rng.next() * pool.length)) % pool.length];
};

/**
 * The n-th item of `items` (without `current`) in an order that depends on the style, so that variants 0, 1, 2 of one request always
 * take different items (the old random pick could give two variants the same scheme or the same photo look).
 */
function nth<T>(items: readonly T[], base: Dna, pick: number, salt: string, current?: T): T {
  const pool = items.filter(item => item !== current);
  return pool[(seedNumber(`${base.hash}:${salt}`) + pick) % pool.length];
}

/**
 * What the photo looks like on a slide is decided by the archetype (full-bleed, framed card, arch, polaroid sheet, halftone, half field…),
 * the grade and the scrim; `photo.window` is the matching DNA label. Each look is clearly different from the others at thumbnail size.
 */
export const PHOTO_LOOKS = [
  { archetype: 'center-axis', window: 'full' },
  { archetype: 'masthead', window: 'rect-inset' },
  { archetype: 'arch-window', window: 'arch' },
  { archetype: 'frame-print', window: 'polaroid' },
  { archetype: 'split-field', window: 'split-half' },
  { archetype: 'halftone-hero', window: 'circle' },
  { archetype: 'sticker-collage', window: 'pill' },
  { archetype: 'card-float', window: 'strip' },
] as const satisfies ReadonlyArray<{ archetype: (typeof ARCHETYPES)[number]; window: Dna['photo']['window'] }>;
/** Grades that read at once on a small thumbnail (a subtle one like «cool» or «faded» is only offered when the others are taken). */
const VISIBLE_GRADES = ['duotone', 'mono', 'warm', 'high-key', 'contrast', 'natural', 'faded', 'cool'] as const satisfies readonly (typeof PHOTO_GRADES)[number][];

/** Typefaces of one visual group (kind and width) look alike; variants take faces from different groups. */
export const faceGroup = (face: Face) => `${face.kind}:${face.width}`;
const faceGroupOf = (family: string) => { const face = faceOf(family); return face ? faceGroup(face) : ''; };

/** Words (RU, EN, LV stems) that ask for a specific change, and the axis they touch. */
const RULES: Array<{ re: RegExp; axis: RefineAxis; apply: Tweak }> = [
  { re: /светл|lighter|light\b|gaišāk|gaiš|воздушн|airy/iu, axis: 'colors', apply: (d, p, r) => { d.color.scheme = p % 2 ? 'mono-tonal' : 'paper'; d.color.surfaceL = 0.94 + r.range(-0.02, 0.02); if (d.shape.shadow === 'glass') d.shape.shadow = 'soft'; if (d.photo.grade === 'contrast') d.photo.grade = 'high-key'; } },
  { re: /темн|тёмн|darker|dark\b|tumšāk|tumš|ночн|night/iu, axis: 'colors', apply: (d, p, r) => { d.color.scheme = p % 2 ? 'ink-dark' : 'gradient-wash'; d.color.surfaceL = 0.16 + r.range(-0.03, 0.04); } },
  { re: /ярче|ярк|сочн|brighter|bright|vivid|spilgt|krāsain/iu, axis: 'colors', apply: (d, p) => { d.color.scheme = p % 2 ? 'duo-split' : 'signal-field'; d.color.signalBudget = p % 2 ? 0.3 : 0.55; } },
  { re: /спокойн|мягч|calm|softer|muted|mierīg|maigāk|приглуш/iu, axis: 'colors', apply: (d, p) => { d.color.scheme = p % 2 ? 'mono-tonal' : 'brand-surface'; d.color.signalBudget = 0.08; if (d.motif.kind !== 'none') d.motif.density = 1; } },
  { re: /контраст|contrast|kontrast/iu, axis: 'colors', apply: d => { d.color.signalBudget = 0.55; d.photo.grade = 'contrast'; } },
  { re: /крупн|bigger|larger|lielāk|огромн|huge/iu, axis: 'font', apply: d => { d.type.headlineClass = 'display'; } },
  { re: /мельч|мельк|smaller|mazāk/iu, axis: 'font', apply: d => { d.type.headlineClass = 'medium'; } },
  { re: /заглавн|caps|upper|lielie/iu, axis: 'font', apply: d => { d.type.case = 'upper'; } },
  { re: /строчн|lowercase|mazie\s+burti/iu, axis: 'font', apply: d => { d.type.case = 'lower'; } },
  { re: /больше фото|больше картин|more photo|photo.*bigger|vairāk foto|foto lielāk|во весь экран|full.?bleed|на весь/iu, axis: 'photo', apply: (d, p) => { { const look = PHOTO_LOOKS[p % 2 ? 4 : 0]; d.photo.window = look.window; d.composition.archetype = look.archetype; } d.composition.textMass = Math.min(d.composition.textMass, 0.4); if (d.photo.scrim === 'none') d.photo.scrim = 'bottom-gradient'; } },
  { re: /меньше фото|less photo|mazāk foto/iu, axis: 'photo', apply: (d, p) => { { const look = PHOTO_LOOKS[p % 2 ? 2 : 1]; d.photo.window = look.window; d.composition.archetype = look.archetype; } d.composition.textMass = Math.max(d.composition.textMass, 0.5); } },
  { re: /проще|минимал|чище|simpler|simple|clean|minimal|vienkāršāk|tīrāk/iu, axis: 'layout', apply: d => { d.motif.kind = 'none'; delete d.motif.glyph; d.motif.texture = 'none'; d.composition.panorama = 'none'; d.composition.margin = 96; } },
  { re: /богаче|насыщ|декор|richer|busier|decor|bagātāk|dekor/iu, axis: 'layout', apply: (d, p, r) => { d.motif.kind = d.motif.kind === 'none' ? cycle(MOTIF_KINDS.filter(k => k !== 'none'), p, r) : d.motif.kind; d.motif.density = 3; d.composition.panorama = 'band'; } },
  { re: /воздух|просторн|airier|spacious|more air|vairāk gaisa|plašāk/iu, axis: 'layout', apply: d => { d.composition.margin = 120; d.composition.textMass = Math.min(d.composition.textMass, 0.38); } },
];

/** What the chips change (and, with no text, what a variant changes). */
const AXIS_TWEAKS: Record<RefineAxis, Tweak> = {
  colors: (d, p, r) => {
    d.color.scheme = nth(SCHEMES, d, p, 'scheme', d.color.scheme);
    d.color.harmony = nth(['mono', 'analogous', 'complementary', 'split'] as const, d, p, 'harmony', d.color.harmony);
    if (r.chance(0.5)) d.color.signalBudget = cycle([0.08, 0.15, 0.3, 0.55] as const, p, r, d.color.signalBudget);
  },
  font: (d, p, r) => {
    // One face from each visual group (serif, narrow display, wide display, slab, mono, sans…), never the current group.
    const current = faceGroupOf(d.type.heading.family);
    const heads = FACES.filter(face => face.heading && face.family !== d.type.heading.family);
    const groups = [...new Set(heads.map(faceGroup))].filter(group => group !== current);
    const group = nth(groups, d, p, 'face-group');
    const inGroup = heads.filter(face => faceGroup(face) === group);
    const face = inGroup[Math.floor(r.next() * inGroup.length)];
    d.type.heading = ref(face.family, face.single ? 400 : 700);
    d.type.tracking = d.type.case === 'upper' ? face.trackUpper : face.trackMixed;
    const partners = BODY_PARTNERS[face.family] ?? ['Inter'];
    d.type.body = ref(partners[p % partners.length], 400);
    if (face.italic) d.type.accent = ref(face.italic, 700); else if (d.type.accent && face.kind !== 'serif') delete d.type.accent;
  },
  layout: (d, p, r) => {
    d.composition.archetype = nth(ARCHETYPES, d, p, 'archetype', d.composition.archetype);
    d.composition.mirror = !d.composition.mirror;
    d.composition.rhythm = cycle(RHYTHMS, p, r, d.composition.rhythm);
    d.composition.panorama = cycle(PANORAMAS, p, r, d.composition.panorama);
    d.composition.margin = cycle(MARGINS, p, r, d.composition.margin);
    d.shape.family = cycle(SHAPE_FAMILIES, p, r, d.shape.family);
    d.chrome.numbering = cycle(NUMBERINGS, p, r, d.chrome.numbering);
    d.chrome.cta = cycle(CTA_STYLES, p, r, d.chrome.cta);
    d.motif.kind = cycle(MOTIF_KINDS, p, r, d.motif.kind);
    if (d.motif.kind === 'glyph') d.motif.glyph = cycle(GLYPHS, p, r);
    d.motif.texture = cycle(TEXTURES, p, r, d.motif.texture);
    d.signature = cycle(SIGNATURES, p, r, d.signature);
  },
  photo: (d, p, r, axes) => {
    // With the layout chip too, the layout decides the archetype; the photo then changes its grade and crop only.
    if (!axes.has('layout')) {
      const look = nth(PHOTO_LOOKS.filter(item => item.archetype !== d.composition.archetype), d, p, 'photo-look');
      d.composition.archetype = look.archetype; d.photo.window = look.window;
    }
    d.photo.grade = nth(VISIBLE_GRADES, d, p, 'grade', d.photo.grade);
    if (d.photo.scrim === 'none') d.photo.scrim = 'bottom-gradient';
    d.photo.zoom = Math.round(r.range(1, 1.3) * 100) / 100;
    d.photo.focus = { x: Math.round(r.range(0.35, 0.65) * 100) / 100, y: Math.round(r.range(0.3, 0.5) * 100) / 100 };
  },
};

/** The axes a request touches: the chips, and what the words ask for. With neither, colours and layout (a plain «другой вариант»). */
export function refineAxes(text: string, chips: readonly RefineAxis[]): RefineAxis[] {
  const axes = new Set<RefineAxis>(chips);
  for (const rule of RULES) if (rule.re.test(text)) axes.add(rule.axis);
  if (!axes.size) { axes.add('colors'); axes.add('layout'); }
  return REFINE_AXES.filter(axis => axes.has(axis));
}

/**
 * Up to `count` variants of `base`, each different from it and from the others. Words in `text` apply their own change first; a chip with
 * no matching word (or no words at all) changes that axis the way the variant number dictates. Axes not asked for are not touched.
 */
export function refineVariants(base: Dna, request: { text?: string; chips?: readonly RefineAxis[] } = {}, count = REFINE_COUNT): Dna[] {
  const text = (request.text ?? '').replace(/\s+/gu, ' ').trim().slice(0, 200);
  const chips = request.chips ?? [];
  const axes = refineAxes(text, chips);
  const ruled = RULES.filter(rule => rule.re.test(text));
  const ruledAxes = new Set(ruled.map(rule => rule.axis));
  const out: Dna[] = [];
  for (let attempt = 0; attempt < count + 6 && out.length < count; attempt++) {
    const rng = new Rng(`${base.hash}:${text.toLowerCase()}:${chips.join(',')}:${attempt}`);
    const next: Dna = JSON.parse(JSON.stringify(base));
    const axisSet: ReadonlySet<RefineAxis> = new Set(axes);
    for (const rule of ruled) rule.apply(next, attempt, rng, axisSet);
    for (const axis of axes) {
      // An axis the words already handled is only nudged by later attempts, so the first variants follow the words closely.
      if (ruledAxes.has(axis) && attempt < count) continue;
      AXIS_TWEAKS[axis](next, attempt, rng, axisSet);
    }
    const snapped = snapDna(next).dna;
    snapped.seed = fnv1a(`${base.seed}:${text}:${chips.join(',')}:${attempt}`);
    snapped.hash = dnaHash(snapped);
    snapped.source = 'seeded';
    snapped.intent = { ...base.intent, note: base.intent.note };
    if (snapped.hash === base.hash || out.some(item => item.hash === snapped.hash || distance(item, snapped) < 1)) continue;
    out.push(snapped);
  }
  return out;
}
