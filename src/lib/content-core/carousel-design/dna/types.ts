/**
 * Design DNA: the compact, closed-vocabulary description of a brand's carousel look (PLAN-UNIQUE section 3).
 * The DNA holds intent (enums and clamped dials); the engine owns every coordinate and colour.
 * Pure and isomorphic: nothing in `dna/` imports server code.
 */
export const DNA_VERSION = 1 as const;

export const ARCHETYPES = ['masthead', 'poster-stack', 'split-field', 'arch-window', 'giant-numeral', 'card-float', 'center-axis', 'sticker-collage', 'frame-print', 'diagonal-band', 'ledger', 'halftone-hero'] as const;
export type Archetype = (typeof ARCHETYPES)[number];

export const STYLE_TAGS = ['minimal', 'warm', 'bold', 'editorial', 'luxury', 'playful', 'techno', 'organic', 'retro', 'brutal', 'soft', 'clinical', 'festive', 'rugged', 'romantic', 'corporate'] as const;
export type StyleTag = (typeof STYLE_TAGS)[number];

export const MARGINS = [56, 72, 84, 96, 120] as const;
export const TEXT_SHAPES = ['ragged', 'stacked', 'narrow'] as const;
export const RHYTHMS = ['steady', 'alternate', 'checker', 'crescendo'] as const;
export const PANORAMAS = ['none', 'line', 'band', 'blob'] as const;
export const FOCALS = ['type', 'numeral', 'photo', 'shape', 'initial'] as const;
export const ALIGNS = ['start', 'center', 'end'] as const;

export const HEADLINE_CLASSES = ['display', 'large', 'medium'] as const;
export const CASES = ['upper', 'sentence', 'lower'] as const;
export const ACCENT_MODES = ['color', 'highlight', 'underline', 'squiggle'] as const;
export const NUMERAL_STYLES = ['solid', 'outline', 'ghost', 'serif-italic'] as const;

export const SCHEMES = ['brand-surface', 'signal-field', 'paper', 'ink-dark', 'duo-split', 'gradient-wash', 'mono-tonal'] as const;
export const HARMONIES = ['mono', 'analogous', 'complementary', 'split'] as const;
export const SIGNAL_BUDGETS = [0.08, 0.15, 0.3, 0.55] as const;
export const INVERT_EVERY = [0, 2, 3] as const;

export const SHAPE_FAMILIES = ['sharp', 'soft', 'pill', 'arched', 'organic', 'geometric', 'technical'] as const;
export const RADII = [0, 8, 20, 36, 999] as const;
export const STROKES = [0, 2, 4, 8] as const;
export const SHADOWS = ['none', 'hard-offset', 'soft', 'glass'] as const;

export const MOTIF_KINDS = ['none', 'blob', 'arcs', 'stars', 'wave', 'halftone', 'crosshair', 'stripes', 'rings', 'glyph'] as const;
export const GLYPHS = ['sun', 'asterisk', 'flower', 'burst', 'plus', 'diamond', 'arrow', 'spiral', 'bolt', 'leaf', 'heart', 'ring'] as const;
export const MOTIF_SCALES = ['small', 'medium', 'giant'] as const;
export const MOTIF_PLACEMENTS = ['corner', 'edge', 'behind-type', 'seam'] as const;
export const TEXTURES = ['none', 'grain', 'paper', 'halftone', 'hatch', 'grid'] as const;

export const PHOTO_WINDOWS = ['full', 'arch', 'circle', 'pill', 'rect-inset', 'split-half', 'polaroid', 'strip'] as const;
export const PHOTO_GRADES = ['natural', 'duotone', 'mono', 'warm', 'cool', 'high-key', 'faded', 'contrast'] as const;
export const SCRIMS = ['bottom-gradient', 'veil', 'plate', 'none'] as const;
export const PHOTO_DIRECTIONS = ['soft-daylight', 'studio-clean', 'moody-low-key', 'golden-hour', 'flat-lay', 'macro-detail', 'architectural'] as const;

export const NUMBERINGS = ['none', 'counter', 'ghost-numeral', 'bar', 'dots', 'ring', 'tab', 'ticker'] as const;
export const SWIPE_CUES = ['arrow', 'chevrons', 'edge-peek', 'none'] as const;
export const CTA_STYLES = ['pill', 'block', 'underline', 'arrow-circle', 'stamp', 'ticket', 'outline', 'handle-tag'] as const;
export const FOOTERS = ['start', 'center', 'split'] as const;
export const LOGO_PLACES = ['corner', 'masthead', 'footer', 'watermark'] as const;

export const SIGNATURES = ['outlined-numerals', 'marker-highlight', 'cropped-initial', 'name-ticker', 'corner-brackets', 'squiggle-underline', 'dotted-leaders', 'stamp-circle', 'offset-echo', 'tape-label'] as const;
export type SignatureMove = (typeof SIGNATURES)[number];

/** `bundled` families ship with the app; `brand` means the brand kit's own font is used at render time (the DNA keeps its partner). */
export type FamilyRef = { family: string; weight: 400 | 700; source: 'bundled' | 'brand' };

export type Composition = {
  archetype: Archetype;
  /** Mirrors the arrangement (text left vs right, rule top vs bottom). */
  mirror: boolean;
  margin: (typeof MARGINS)[number];
  align: (typeof ALIGNS)[number];
  focal: (typeof FOCALS)[number];
  /** Share of the canvas the text block may take (0.28-0.62); lower means more air. */
  textMass: number;
  textShape: (typeof TEXT_SHAPES)[number];
  rhythm: (typeof RHYTHMS)[number];
  panorama: (typeof PANORAMAS)[number];
};

export type Typography = {
  heading: FamilyRef;
  body: FamilyRef;
  /** Italic or script partner used for numerals and quote marks. */
  accent?: FamilyRef;
  headlineClass: (typeof HEADLINE_CLASSES)[number];
  case: (typeof CASES)[number];
  /** Letter spacing of the headline in px at 100 px (-3..8). */
  tracking: number;
  /** Headline line height factor (0.9-1.25). */
  leading: number;
  accentStyle: (typeof ACCENT_MODES)[number];
  numeralStyle: (typeof NUMERAL_STYLES)[number];
};

export type ColorRoles = {
  scheme: (typeof SCHEMES)[number];
  harmony: (typeof HARMONIES)[number];
  /** Surface lightness within the scheme (OKLCH L, 0.12-0.97); the engine clamps it for contrast. */
  surfaceL: number;
  signalBudget: (typeof SIGNAL_BUDGETS)[number];
  invertEvery: (typeof INVERT_EVERY)[number];
};

export type ShapeLanguage = {
  family: (typeof SHAPE_FAMILIES)[number];
  radius: (typeof RADII)[number];
  stroke: (typeof STROKES)[number];
  shadow: (typeof SHADOWS)[number];
};

export type Motif = {
  kind: (typeof MOTIF_KINDS)[number];
  glyph?: (typeof GLYPHS)[number];
  density: 1 | 2 | 3;
  scale: (typeof MOTIF_SCALES)[number];
  placement: (typeof MOTIF_PLACEMENTS)[number];
  texture: (typeof TEXTURES)[number];
  /** 0.02-0.09 */
  textureOpacity: number;
};

export type PhotoTreatment = {
  window: (typeof PHOTO_WINDOWS)[number];
  grade: (typeof PHOTO_GRADES)[number];
  scrim: (typeof SCRIMS)[number];
  zoom: number;
  focus: { x: number; y: number };
  /** Art direction appended to the image prompt (the engine maps it to a fixed sentence later). */
  direction: (typeof PHOTO_DIRECTIONS)[number];
};

export type Chrome = {
  numbering: (typeof NUMBERINGS)[number];
  swipeCue: (typeof SWIPE_CUES)[number];
  cta: (typeof CTA_STYLES)[number];
  footer: (typeof FOOTERS)[number];
  logo: (typeof LOGO_PLACES)[number];
};

export type Dna = {
  v: typeof DNA_VERSION;
  /** fnv1a hex of brandId|briefHash|reroll */
  seed: string;
  /** Uniqueness key: hash of the canonical JSON without seed, intent and hash itself. */
  hash: string;
  source: 'llm' | 'seeded' | 'preset';
  intent: { tags: StyleTag[]; words: string[]; note: string };
  composition: Composition;
  type: Typography;
  color: ColorRoles;
  shape: ShapeLanguage;
  motif: Motif;
  photo: PhotoTreatment;
  chrome: Chrome;
  signature: SignatureMove;
};
