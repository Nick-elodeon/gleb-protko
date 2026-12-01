import { designSignals, type AutoBrand, type Signals } from '../auto';
import { dnaHash, makeDna } from './presets';
import { snapDna } from './schema';
import { TEMPLATE_DNAS } from './templates';
import { fnv1a, Rng, seedNumber } from './seed';
import { faceOf, FACES, ref, BODY_PARTNERS } from './typefaces';
import {
  ARCHETYPES, CTA_STYLES, GLYPHS, MARGINS, MOTIF_KINDS, NUMBERINGS, PANORAMAS, PHOTO_DIRECTIONS, PHOTO_GRADES, PHOTO_WINDOWS, RHYTHMS, SCHEMES, SHAPE_FAMILIES, SIGNATURES, STYLE_TAGS, TEXTURES,
  type Archetype, type Dna, type StyleTag,
} from './types';
import { distance, MIN_BRAND_DISTANCE, MIN_TEMPLATE_DISTANCE } from './vector';

/** Archetypes whose builders exist. */
export const SHIPPED_ARCHETYPES: readonly Archetype[] = ['masthead', 'poster-stack', 'split-field', 'arch-window', 'giant-numeral', 'card-float', 'center-axis', 'sticker-collage', 'frame-print', 'diagonal-band', 'ledger', 'halftone-hero'];

type Mood = Partial<Record<StyleTag, number>>;
export type TagWeights = Partial<Record<StyleTag, number>>;

const ARCH_MOOD: Record<Archetype, Mood> = {
  masthead: { editorial: 1, luxury: 0.6, minimal: 0.5, corporate: 0.5, romantic: 0.3 },
  'poster-stack': { bold: 1, brutal: 1, rugged: 0.8, techno: 0.6, minimal: 0.4, corporate: 0.3 },
  'split-field': { bold: 0.7, corporate: 0.8, playful: 0.4, techno: 0.5, clinical: 0.5, festive: 0.3 },
  'arch-window': { romantic: 1, organic: 1, soft: 0.9, warm: 0.8, minimal: 0.5, luxury: 0.5, clinical: 0.4 },
  'giant-numeral': { bold: 0.6, techno: 0.8, editorial: 0.5, minimal: 0.6, corporate: 0.6, brutal: 0.5 },
  'card-float': { soft: 0.7, playful: 0.6, techno: 0.7, clinical: 0.7, corporate: 0.8, warm: 0.4 },
  'center-axis': { luxury: 1, romantic: 0.8, editorial: 0.5, minimal: 0.6, clinical: 0.6, corporate: 0.4 },
  'sticker-collage': { playful: 1, festive: 1, retro: 0.8, bold: 0.5, brutal: 0.5 },
  'frame-print': { warm: 0.8, retro: 0.8, organic: 0.6, romantic: 0.5, editorial: 0.5 },
  'diagonal-band': { bold: 1, festive: 0.7, rugged: 0.8, brutal: 0.6, playful: 0.5, techno: 0.5 },
  ledger: { corporate: 0.8, clinical: 0.7, techno: 0.7, minimal: 0.6, editorial: 0.5, brutal: 0.4 },
  'halftone-hero': { retro: 0.9, brutal: 0.8, bold: 0.6, techno: 0.5, playful: 0.5, rugged: 0.4 },
};

const SCHEME_MOOD: Record<(typeof SCHEMES)[number], Mood> = {
  'brand-surface': {},
  'signal-field': { bold: 1, playful: 0.9, festive: 0.8, brutal: 0.6, retro: 0.5 },
  paper: { editorial: 1, warm: 1, minimal: 0.9, organic: 0.8, romantic: 0.7, luxury: 0.3, retro: 0.6 },
  'ink-dark': { luxury: 1, techno: 1, brutal: 0.5, rugged: 0.6, bold: 0.4 },
  'duo-split': { playful: 0.7, retro: 0.7, bold: 0.5, festive: 0.6, corporate: 0.4 },
  'gradient-wash': { techno: 0.9, soft: 0.6, luxury: 0.4, romantic: 0.4, playful: 0.3 },
  'mono-tonal': { soft: 1, clinical: 0.9, minimal: 0.9, romantic: 0.7, corporate: 0.6, organic: 0.5 },
};

const SHAPE_MOOD: Record<(typeof SHAPE_FAMILIES)[number], Mood> = {
  sharp: { brutal: 1, editorial: 0.9, luxury: 0.6, corporate: 0.5, minimal: 0.5, rugged: 0.6 },
  soft: { soft: 1, warm: 0.8, clinical: 0.8, corporate: 0.6, organic: 0.5 },
  pill: { playful: 1, festive: 0.8, techno: 0.6, soft: 0.5 },
  arched: { romantic: 1, organic: 0.8, luxury: 0.6, soft: 0.6 },
  organic: { organic: 1, playful: 0.6, warm: 0.6, romantic: 0.4 },
  geometric: { retro: 1, bold: 0.7, techno: 0.6, festive: 0.5 },
  technical: { techno: 1, brutal: 0.7, clinical: 0.6, minimal: 0.4, rugged: 0.3 },
};
const ARCH_SHAPES: Partial<Record<Archetype, Partial<Record<(typeof SHAPE_FAMILIES)[number], number>>>> = {
  'arch-window': { arched: 4, organic: 1.5, soft: 1.5 }, masthead: { sharp: 3, technical: 1 }, 'poster-stack': { sharp: 2, technical: 2, geometric: 2 },
  'center-axis': { sharp: 2, arched: 2 }, 'sticker-collage': { pill: 2, geometric: 2, organic: 2 }, 'card-float': { soft: 2.5, pill: 1.5 }, 'frame-print': { soft: 2, sharp: 1.5, organic: 1 }, 'diagonal-band': { sharp: 2.5, geometric: 2, technical: 1.5 }, ledger: { technical: 3, sharp: 2 }, 'halftone-hero': { geometric: 2, sharp: 2, technical: 1 }, 'split-field': { sharp: 1.5, geometric: 1.5, soft: 1 }, 'giant-numeral': { sharp: 1.5, technical: 1.5, geometric: 1 },
};

const MOTIF_MOOD: Record<(typeof MOTIF_KINDS)[number], Mood> = {
  none: { minimal: 0.8, editorial: 0.4, clinical: 0.5 }, blob: { organic: 1, soft: 0.8, playful: 0.7, warm: 0.6 }, arcs: { retro: 0.8, soft: 0.5, minimal: 0.5, romantic: 0.5 },
  stars: { festive: 1, playful: 0.8, retro: 0.5, luxury: 0.3 }, wave: { playful: 0.8, organic: 0.7, retro: 0.6, warm: 0.4 }, halftone: { retro: 0.9, brutal: 0.7, playful: 0.5, bold: 0.5 },
  crosshair: { techno: 1, brutal: 0.8, clinical: 0.6, minimal: 0.5 }, stripes: { retro: 0.8, bold: 0.6, rugged: 0.6, techno: 0.4 }, rings: { techno: 0.8, minimal: 0.6, luxury: 0.5, clinical: 0.5 },
  glyph: { playful: 0.7, festive: 0.7, bold: 0.5, retro: 0.6, romantic: 0.4 },
};

const TEXTURE_MOOD: Record<(typeof TEXTURES)[number], Mood> = {
  none: { minimal: 1, clinical: 0.8, corporate: 0.7, soft: 0.5, techno: 0.5 }, grain: { luxury: 0.9, retro: 0.8, rugged: 0.7, bold: 0.5, brutal: 0.6, romantic: 0.5 },
  paper: { warm: 1, editorial: 0.8, organic: 0.9, romantic: 0.5 }, halftone: { retro: 1, brutal: 0.7, playful: 0.5 }, hatch: { editorial: 0.8, retro: 0.6, rugged: 0.5 }, grid: { techno: 1, clinical: 0.6, brutal: 0.5, minimal: 0.5 },
};

const SIGNATURE_MOOD: Record<(typeof SIGNATURES)[number], Mood> = {
  'outlined-numerals': { bold: 0.8, techno: 0.7, brutal: 0.7, minimal: 0.5, editorial: 0.4 }, 'marker-highlight': { playful: 0.9, bold: 0.7, retro: 0.6, warm: 0.5, festive: 0.4 },
  'cropped-initial': { luxury: 0.8, editorial: 0.9, minimal: 0.6, romantic: 0.5, corporate: 0.4 }, 'name-ticker': { bold: 0.8, brutal: 0.8, playful: 0.5, techno: 0.6, festive: 0.5 },
  'corner-brackets': { techno: 0.9, clinical: 0.6, minimal: 0.6, brutal: 0.5, corporate: 0.5, luxury: 0.4 }, 'squiggle-underline': { playful: 1, warm: 0.7, organic: 0.7, soft: 0.5, festive: 0.4 },
  'dotted-leaders': { editorial: 0.8, retro: 0.6, minimal: 0.6, corporate: 0.5, warm: 0.4 }, 'stamp-circle': { retro: 0.9, festive: 0.7, warm: 0.6, rugged: 0.5, luxury: 0.4 },
  'offset-echo': { bold: 0.9, brutal: 0.7, playful: 0.5, retro: 0.6, techno: 0.5 }, 'tape-label': { warm: 0.8, retro: 0.8, playful: 0.7, organic: 0.6, rugged: 0.4 },
};

const lex: Array<[StyleTag, string]> = [
  ['minimal', 'минимал|minimal|vienkār|чистый дизайн|простой'], ['warm', 'тёпл|тепл|уют|silt|warm|cozy|mājīg'], ['bold', 'дерзк|bold|смел|drosm|яркий акцент|контраст'],
  ['editorial', 'журнал|magazine|žurnāl|editorial|kinfolk|газет'], ['luxury', 'люкс|премиум|luxury|premium|дорог|элегант|elegan|изыск|greznu'], ['playful', 'игрив|весел|playful|rotaļ|jautr|детск|забав|fun'],
  ['techno', 'техно|tech|футур|futur|нейро|digital|tehnolog|кибер|saas|ai'], ['organic', 'органик|natur|природ|eco|эко|dabisk|organisk|зелен'], ['retro', 'ретро|retro|vintage|винтаж|90|80-х|70-х'],
  ['brutal', 'брутал|brutal|жёстк|жестк|грубый|сурово'], ['soft', 'нежн|soft|mīkst|мягк|пастел|pastel'], ['clinical', 'клиник|clean|стерильн|medical|tīrs|аккурат|медиц'],
  ['festive', 'праздн|festive|svētk|новогод|подар|gift'], ['rugged', 'rugged|мастерск|workshop|рабоч|мужск|industr|индустри'], ['romantic', 'романт|romantic|romantisk|свадеб|wedding|цвет|ziedi'], ['corporate', 'строг|корпор|corporate|business|делов|uzņēm|b2b|консалт'],
];

/** Free, deterministic reading of a style description: RU/LV/EN stems to style tags. */
export function lexiconTags(text: string): StyleTag[] {
  const t = text.toLowerCase();
  return lex.filter(([, stems]) => stems.split('|').some(stem => t.includes(stem))).map(([tag]) => tag);
}

const SIGNAL_TAGS: Partial<Record<keyof Signals, Mood>> = {
  tech: { techno: 1, minimal: 0.3 }, shop: { corporate: 0.6, bold: 0.4 }, food: { warm: 0.9, playful: 0.5, organic: 0.4 }, luxury: { luxury: 1, minimal: 0.3 }, beauty: { soft: 0.8, romantic: 0.6, minimal: 0.3 },
  edu: { corporate: 0.6, editorial: 0.4 }, young: { playful: 1, festive: 0.7 }, craft: { organic: 0.7, warm: 0.6, rugged: 0.3 }, media: { editorial: 1 }, fashion: { bold: 0.6, editorial: 0.7, luxury: 0.3 },
  estate: { minimal: 0.7, luxury: 0.5 }, arch: { minimal: 1, brutal: 0.4 }, dark: { luxury: 0.3, techno: 0.3 }, highSat: { bold: 0.5, playful: 0.4 }, lowSat: { minimal: 0.4, soft: 0.3, editorial: 0.2 },
  sale: { bold: 0.5, festive: 0.3 }, brand: { editorial: 0.2 }, educ: { corporate: 0.3 }, inspir: { romantic: 0.3, soft: 0.2 }, news: { editorial: 0.4, bold: 0.3 },
};

export type SeedBrand = AutoBrand;
export type SeedOptions = {
  /** Tags the person asked for (chips and lexicon): they weigh fully and lock their axes. */
  tags?: readonly StyleTag[];
  brief?: string;
  reroll?: number;
  /** Looks to stay away from: other brands' DNAs and the previous looks of this brand. */
  others?: readonly Dna[];
  /** The ten templates as DNA-shaped vectors. */
  templates?: readonly Dna[];
  archetypes?: readonly Archetype[];
  minBrand?: number;
  minTemplate?: number;
};

/** Seed of a DNA: the same brand, brief and reroll counter always produce the same look. */
export const seedOf = (brandId: string, brief: string, reroll: number) => fnv1a(`${brandId}:${fnv1a(brief.trim().toLowerCase())}:${reroll}`);

/** The tag weights a brand carries: asked-for tags fully, brand signals (industry, colours) as hints. */
export function tagWeights(brand: SeedBrand, asked: readonly StyleTag[] = [], brief = ''): TagWeights {
  const out: TagWeights = {};
  const add = (tag: StyleTag, w: number) => { out[tag] = Math.min(1.6, (out[tag] ?? 0) + w); };
  for (const tag of asked) add(tag, 1.2);
  for (const tag of lexiconTags(brief)) add(tag, 1);
  const signals = designSignals(brand);
  for (const [key, value] of Object.entries(signals) as Array<[keyof Signals, number]>) for (const [tag, w] of Object.entries(SIGNAL_TAGS[key] ?? {}) as Array<[StyleTag, number]>) add(tag, w * value * 0.7);
  return out;
}

const score = (tags: TagWeights, mood: Mood) => 0.14 + Object.entries(mood).reduce((sum, [tag, w]) => sum + (tags[tag as StyleTag] ?? 0) * (w ?? 0), 0);

function pickBy<T>(rng: Rng, items: readonly T[], tags: TagWeights, mood: (item: T) => Mood, tilt: (item: T) => number = () => 1) {
  return rng.weighted(items, item => score(tags, mood(item)) * tilt(item));
}

/** A complete DNA for a brand, deterministic in (brand, brief, reroll). `source` is `seeded`. */
export function generateDna(brand: SeedBrand, options: SeedOptions = {}): Dna {
  const brief = options.brief ?? '';
  const reroll = options.reroll ?? 0;
  const seed = seedOf(brand.brandId, brief, reroll);
  const rng = new Rng(seedNumber(seed));
  const asked = [...new Set([...(options.tags ?? []), ...lexiconTags(brief)])];
  const tags = tagWeights(brand, asked, brief);
  const archetypes = options.archetypes ?? SHIPPED_ARCHETYPES;
  const top = (Object.entries(tags) as Array<[StyleTag, number]>).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([tag]) => tag);

  const archetype = pickBy(rng, archetypes, tags, a => ARCH_MOOD[a]);
  const shapeFamily = pickBy(rng, SHAPE_FAMILIES, tags, s => SHAPE_MOOD[s], s => ARCH_SHAPES[archetype]?.[s] ?? 1);
  const radius = ({ sharp: 0, technical: 8, geometric: rng.pick([0, 8, 20] as const), soft: rng.pick([20, 36] as const), pill: 999, arched: 36, organic: 36 } as const)[shapeFamily];
  const scheme = pickBy(rng, SCHEMES, tags, s => SCHEME_MOOD[s], s => s === 'brand-surface' ? 1.4 : 1);
  const motifKind = pickBy(rng, MOTIF_KINDS, tags, m => MOTIF_MOOD[m]);
  const texture = pickBy(rng, TEXTURES, tags, t => TEXTURE_MOOD[t]);
  const signature = pickBy(rng, SIGNATURES, tags, s => SIGNATURE_MOOD[s]);

  // Type: archetype tilts the family kind; the pair keeps one display voice and a quiet body face.
  const kindTilt: Partial<Record<Archetype, (kind: string, width: string) => number>> = {
    masthead: kind => kind === 'serif' ? 2.4 : kind === 'display' ? 0.8 : 0.5, 'poster-stack': (kind, width) => width === 'narrow' ? 2.2 : kind === 'display' ? 1.8 : 0.9,
    'center-axis': kind => kind === 'serif' ? 2.8 : 0.4, 'arch-window': kind => kind === 'serif' ? 1.8 : kind === 'sans' ? 0.9 : 1, 'sticker-collage': (kind, width) => width === 'wide' ? 2 : kind === 'display' ? 1.6 : 0.7,
    'card-float': kind => kind === 'sans' ? 1.6 : 0.8, 'giant-numeral': kind => kind === 'display' || kind === 'mono' ? 1.6 : 1,
    'frame-print': kind => kind === 'serif' || kind === 'slab' ? 1.8 : kind === 'script' ? 0.4 : 1, 'diagonal-band': (kind, width) => width === 'narrow' || kind === 'display' ? 1.8 : 0.9,
    ledger: kind => kind === 'mono' ? 2.2 : kind === 'sans' ? 1.3 : 0.7, 'halftone-hero': kind => kind === 'display' || kind === 'slab' ? 1.8 : 0.9,
  };
  const heading = pickBy(rng, FACES.filter(face => face.heading), tags, face => face.mood, face => kindTilt[archetype]?.(face.kind, face.width) ?? 1);
  const bodyFamily = rng.pick(BODY_PARTNERS[heading.family] ?? ['Inter']);
  const bodyFace = faceOf(bodyFamily)!;
  const upperLeaning = (tags.bold ?? 0) + (tags.brutal ?? 0) + (tags.techno ?? 0) + (tags.rugged ?? 0) + (tags.luxury ?? 0) * 0.6;
  const softLeaning = (tags.playful ?? 0) + (tags.warm ?? 0) + (tags.soft ?? 0) + (tags.organic ?? 0) + (tags.romantic ?? 0) * 0.5;
  const caseMode = archetype === 'poster-stack' || heading.width === 'narrow' && heading.kind === 'display' ? 'upper' : rng.weighted(['upper', 'sentence', 'lower'] as const, c => c === 'upper' ? 0.3 + upperLeaning : c === 'sentence' ? 0.35 + softLeaning : 0.05 + (tags.minimal ?? 0) * 0.3 + (tags.techno ?? 0) * 0.1);
  const headlineClass = ({ 'poster-stack': 'display', 'giant-numeral': 'large', masthead: 'large', 'sticker-collage': 'large', 'split-field': 'large', 'arch-window': 'medium', 'center-axis': 'medium', 'card-float': 'medium', ledger: 'medium', 'halftone-hero': 'display' } as Partial<Record<Archetype, Dna['type']['headlineClass']>>)[archetype] ?? 'large';
  const headlineJitter = rng.chance(0.22) ? (headlineClass === 'display' ? 'large' : headlineClass === 'medium' ? 'large' : 'display') : headlineClass;
  const accentStyle = signature === 'marker-highlight' ? 'highlight' : signature === 'squiggle-underline' ? 'squiggle' : rng.weighted(['color', 'highlight', 'underline', 'squiggle'] as const, s => s === 'color' ? 0.5 : s === 'highlight' ? 0.12 + (tags.bold ?? 0) * 0.2 + (tags.playful ?? 0) * 0.25 : s === 'underline' ? 0.2 + (tags.editorial ?? 0) * 0.3 : 0.08 + (tags.playful ?? 0) * 0.2);
  const accentItalic = heading.italic ?? undefined;
  const type: Dna['type'] = {
    heading: ref(heading.family, heading.single ? 400 : 700), body: ref(bodyFamily, 400),
    ...(accentItalic ? { accent: ref(accentItalic, 700) } : heading.kind === 'script' ? {} : {}),
    headlineClass: headlineJitter, case: caseMode,
    tracking: caseMode === 'upper' ? heading.trackUpper : heading.trackMixed, leading: caseMode === 'upper' ? (headlineJitter === 'display' ? 0.94 : 1.02) : heading.kind === 'serif' ? 1.08 : 1.04,
    accentStyle, numeralStyle: signature === 'outlined-numerals' ? 'outline' : accentItalic ? rng.pick(['serif-italic', 'solid', 'ghost'] as const) : rng.pick(['solid', 'ghost', 'outline'] as const),
  };
  void bodyFace;

  const mirror = rng.chance(0.5);
  const margin = rng.weighted(MARGINS, m => m === 84 ? 1.2 : m === 72 ? 1 : m === 96 ? (tags.luxury ?? 0) + (tags.minimal ?? 0) + 0.5 : m === 120 ? ((tags.luxury ?? 0) + (tags.minimal ?? 0) + (tags.editorial ?? 0)) * 0.6 : (tags.bold ?? 0) * 0.7 + (tags.brutal ?? 0) * 0.7 + 0.2);
  const rhythm = pickBy(rng, RHYTHMS, tags, r => r === 'steady' ? { minimal: 0.8, corporate: 0.7 } : r === 'alternate' ? { editorial: 0.5, warm: 0.5 } : r === 'checker' ? { bold: 0.7, playful: 0.6 } : { festive: 0.6, bold: 0.5, techno: 0.4 });
  const panorama = rng.weighted(PANORAMAS, p => p === 'none' ? 1.2 : p === 'line' ? 0.7 + (tags.minimal ?? 0) * 0.4 : p === 'band' ? 0.4 + (tags.bold ?? 0) * 0.3 : 0.4 + (tags.soft ?? 0) * 0.4 + (tags.playful ?? 0) * 0.4);
  const focal = archetype === 'giant-numeral' ? 'numeral' : archetype === 'arch-window' || archetype === 'masthead' ? 'photo' : rng.pick(['type', 'shape', 'initial', 'numeral'] as const);

  const shadow = rng.weighted(['none', 'hard-offset', 'soft', 'glass'] as const, s => s === 'none' ? 0.5 + (tags.minimal ?? 0) * 0.6 + (tags.editorial ?? 0) * 0.5 : s === 'hard-offset' ? 0.1 + (tags.brutal ?? 0) + (tags.playful ?? 0) * 0.7 + (tags.retro ?? 0) * 0.7 : s === 'soft' ? 0.3 + (tags.soft ?? 0) + (tags.warm ?? 0) * 0.6 + (tags.corporate ?? 0) * 0.5 : 0.1 + (tags.techno ?? 0) * 0.8 + (tags.luxury ?? 0) * 0.4);

  const photoWindow = archetype === 'arch-window' ? 'arch' : rng.pick(PHOTO_WINDOWS);
  const grade = pickBy(rng, PHOTO_GRADES, tags, g => ({ natural: { warm: 0.4, organic: 0.5, soft: 0.4, corporate: 0.5, playful: 0.4 }, duotone: { techno: 0.8, bold: 0.7, retro: 0.6, brutal: 0.6 }, mono: { luxury: 0.8, editorial: 0.8, brutal: 0.6, minimal: 0.6 }, warm: { warm: 1, romantic: 0.6, organic: 0.5 }, cool: { clinical: 0.9, techno: 0.5, corporate: 0.5 }, 'high-key': { soft: 0.9, clinical: 0.7, minimal: 0.6 }, faded: { retro: 0.9, romantic: 0.6, editorial: 0.4 }, contrast: { bold: 0.8, rugged: 0.6, brutal: 0.6 } } as Record<(typeof PHOTO_GRADES)[number], Mood>)[g]);

  const dna = makeDna({
    seed, source: 'seeded',
    intent: { tags: top.length ? top : asked.slice(0, 3), words: top.slice(0, 3).map(String), note: `${archetype}, ${heading.family}, ${scheme}` },
    composition: { archetype, mirror, margin, align: archetype === 'center-axis' ? 'center' : 'start', focal, textMass: Math.round(rng.range(0.34, 0.56) * 100) / 100, textShape: archetype === 'poster-stack' ? 'stacked' : rng.weighted(['ragged', 'stacked', 'narrow'] as const, s => s === 'ragged' ? 3 : s === 'stacked' ? 0.5 + (tags.bold ?? 0) * 0.6 : 0.6), rhythm, panorama },
    type,
    color: { scheme, harmony: rng.pick(['mono', 'analogous', 'complementary', 'split'] as const), surfaceL: scheme === 'paper' || scheme === 'mono-tonal' ? 0.93 + rng.range(-0.04, 0.03) : 0.17 + rng.range(-0.04, 0.06), signalBudget: scheme === 'signal-field' ? 0.55 : rng.pick([0.08, 0.15, 0.3] as const), invertEvery: rng.weighted([0, 2, 3] as const, v => v === 0 ? 1.4 : 0.8) },
    shape: { family: shapeFamily, radius, stroke: rng.weighted([2, 4, 8] as const, s => s === 2 ? 1.2 : s === 4 ? 1 : 0.35 + (tags.brutal ?? 0) * 0.5) , shadow },
    motif: { kind: motifKind, ...(motifKind === 'glyph' ? { glyph: rng.pick(GLYPHS) } : {}), density: rng.pick([1, 2, 3] as const), scale: rng.pick(['small', 'medium', 'giant'] as const), placement: rng.pick(['corner', 'edge', 'behind-type', 'seam'] as const), texture, textureOpacity: Math.round(rng.range(0.03, 0.08) * 100) / 100 },
    photo: { window: photoWindow, grade, scrim: rng.pick(['bottom-gradient', 'veil', 'plate'] as const), zoom: Math.round(rng.range(1, 1.25) * 100) / 100, focus: { x: 0.5, y: 0.38 }, direction: rng.pick(PHOTO_DIRECTIONS) },
    chrome: {
      numbering: pickBy(rng, NUMBERINGS, tags, n => ({ none: { minimal: 0.3 }, counter: { corporate: 0.7, minimal: 0.5 }, 'ghost-numeral': { editorial: 0.6, bold: 0.5 }, bar: { techno: 0.7, corporate: 0.5, clinical: 0.5 }, dots: { soft: 0.7, minimal: 0.5, warm: 0.4 }, ring: { techno: 0.6, playful: 0.5 }, tab: { playful: 0.6, retro: 0.6, bold: 0.4 }, ticker: { techno: 0.6, brutal: 0.6, retro: 0.4 } } as Record<(typeof NUMBERINGS)[number], Mood>)[n]),
      swipeCue: rng.weighted(['arrow', 'chevrons', 'edge-peek', 'none'] as const, c => c === 'arrow' ? 1.2 : c === 'chevrons' ? 0.8 : c === 'edge-peek' ? 0.6 : 0.25),
      cta: pickBy(rng, CTA_STYLES, tags, c => ({ pill: { soft: 0.5, playful: 0.6, corporate: 0.5 }, block: { bold: 0.6, brutal: 0.7, corporate: 0.5 }, underline: { editorial: 0.9, minimal: 0.8, luxury: 0.6 }, 'arrow-circle': { techno: 0.8, soft: 0.5, minimal: 0.5 }, stamp: { retro: 0.9, festive: 0.7, playful: 0.6 }, ticket: { festive: 0.8, retro: 0.6, warm: 0.4 }, outline: { luxury: 0.7, minimal: 0.7, clinical: 0.5, romantic: 0.5 }, 'handle-tag': { techno: 0.6, playful: 0.5, warm: 0.4 } } as Record<(typeof CTA_STYLES)[number], Mood>)[c]),
      footer: rng.pick(['start', 'center', 'split'] as const), logo: rng.pick(['footer', 'footer', 'corner', 'masthead'] as const),
    },
    signature,
  });
  const snapped = snapDna(dna).dna;
  return mutateApart(snapped, { ...options, templates: options.templates ?? TEMPLATE_DNAS }, rng);
}

// ---- uniqueness ---------------------------------------------------------------------------------------------------------------------

type Mutator = (dna: Dna, rng: Rng) => void;
const other = <T,>(rng: Rng, items: readonly T[], current: T) => rng.pick(items.filter(item => item !== current));

/** Axes in the order they may be changed to move a DNA away from the others (least constrained by the person first). */
const MUTATORS: Array<[string, Mutator]> = [
  ['texture', (d, r) => { d.motif.texture = other(r, TEXTURES, d.motif.texture); }],
  ['rhythm', (d, r) => { d.composition.rhythm = other(r, RHYTHMS, d.composition.rhythm); }],
  ['panorama', (d, r) => { d.composition.panorama = other(r, PANORAMAS, d.composition.panorama); }],
  ['numbering', (d, r) => { d.chrome.numbering = other(r, NUMBERINGS, d.chrome.numbering); }],
  ['cta', (d, r) => { d.chrome.cta = other(r, CTA_STYLES, d.chrome.cta); }],
  ['motif', (d, r) => { d.motif.kind = other(r, MOTIF_KINDS, d.motif.kind); if (d.motif.kind === 'glyph') d.motif.glyph = r.pick(GLYPHS); }],
  ['mirror', d => { d.composition.mirror = !d.composition.mirror; }],
  ['accent', (d, r) => { d.type.accentStyle = other(r, ['color', 'highlight', 'underline', 'squiggle'] as const, d.type.accentStyle); }],
  ['signature', (d, r) => { d.signature = other(r, SIGNATURES, d.signature); }],
  ['grid', (d, r) => { d.composition.margin = other(r, MARGINS, d.composition.margin); }],
  ['photo', (d, r) => { d.photo.grade = other(r, PHOTO_GRADES, d.photo.grade); d.photo.window = other(r, PHOTO_WINDOWS, d.photo.window); }],
  ['body', (d, r) => { const partners = BODY_PARTNERS[d.type.heading.family] ?? ['Inter']; d.type.body = ref(other(r, partners, d.type.body.family), 400); }],
  ['shape', (d, r) => { d.shape.family = other(r, SHAPE_FAMILIES, d.shape.family); }],
  ['scheme', (d, r) => { d.color.scheme = other(r, SCHEMES, d.color.scheme); }],
  ['heading', (d, r) => { const faces = FACES.filter(face => face.heading && face.family !== d.type.heading.family); const face = r.pick(faces); d.type.heading = ref(face.family, face.single ? 400 : 700); d.type.body = ref(r.pick(BODY_PARTNERS[face.family] ?? ['Inter']), 400); d.type.tracking = d.type.case === 'upper' ? face.trackUpper : face.trackMixed; }],
  ['archetype', (d, r) => { d.composition.archetype = other(r, SHIPPED_ARCHETYPES, d.composition.archetype); }],
];

export function nearestDistance(dna: Dna, others: readonly Dna[]) {
  return others.reduce((min, item) => Math.min(min, distance(dna, item)), Infinity);
}

/**
 * Deterministic mutation until the DNA is at least `minBrand` from every other brand and `minTemplate` from every template
 * (at most 14 steps; each step changes one axis, the seeded RNG picks among the candidates that help most). The best DNA found is
 * returned even when the space is crowded: a carousel is never blocked by uniqueness.
 */
export function mutateApart(start: Dna, options: SeedOptions, rng: Rng): Dna {
  const minBrand = options.minBrand ?? MIN_BRAND_DISTANCE, minTemplate = options.minTemplate ?? MIN_TEMPLATE_DISTANCE;
  const others = options.others ?? [], templates = options.templates ?? [];
  const gap = (d: Dna) => Math.min(nearestDistance(d, others) - minBrand, nearestDistance(d, templates) - minTemplate);
  let best = start, bestGap = gap(start);
  let current = start;
  for (let step = 0; step < 14 && bestGap < 0; step++) {
    let pick: { dna: Dna; gap: number } | undefined;
    for (const [, mutate] of MUTATORS.slice(0, Math.min(MUTATORS.length, 6 + step))) {
      const candidate: Dna = JSON.parse(JSON.stringify(current));
      mutate(candidate, rng.fork(`${step}`));
      const snapped = snapDna(candidate).dna;
      const g = gap(snapped);
      if (!pick || g > pick.gap) pick = { dna: snapped, gap: g };
    }
    if (!pick) break;
    current = pick.dna;
    if (pick.gap > bestGap) { best = pick.dna; bestGap = pick.gap; }
  }
  return { ...best, hash: dnaHash(best) };
}

export { ARCHETYPES };
