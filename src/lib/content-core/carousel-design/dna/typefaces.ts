import type { FamilyRef, StyleTag } from './types';

/** Fonts the engine may choose, with what they are good at. Every family here ships in assets/fonts/free (Cyrillic + Latvian). GP always draws with the brand kit's fonts; these faces only shape the look's vector. */
export type Face = {
  family: string;
  css: string;
  kind: 'sans' | 'serif' | 'slab' | 'display' | 'mono' | 'script';
  width: 'narrow' | 'normal' | 'wide';
  /** Used as a headline face (display) or only as running text. */
  heading: boolean;
  body: boolean;
  /** True when the family has one weight only (bold is the same file). */
  single?: boolean;
  /** Digits are old-style (they sit below the cap line): not used for big numerals. */
  oldstyle?: boolean;
  /** Styles this face suits, with strength 0..1. */
  mood: Partial<Record<StyleTag, number>>;
  /** Letter spacing (px at 100 px) that looks right for an uppercase headline, and for sentence case. */
  trackUpper: number;
  trackMixed: number;
  /** Italic twin family (a separate bundled family) for numerals and quotes. */
  italic?: string;
};

export const FACES: readonly Face[] = [
  { family: 'Inter', css: 'Inter, sans-serif', kind: 'sans', width: 'normal', heading: true, body: true, mood: { minimal: 0.8, corporate: 0.9, clinical: 0.8, techno: 0.5 }, trackUpper: 1, trackMixed: -2 },
  { family: 'Montserrat', css: 'Montserrat, sans-serif', kind: 'sans', width: 'wide', heading: true, body: true, mood: { bold: 0.6, corporate: 0.7, festive: 0.4, playful: 0.3 }, trackUpper: 0, trackMixed: -1 },
  { family: 'Manrope', css: 'Manrope, sans-serif', kind: 'sans', width: 'normal', heading: true, body: true, mood: { minimal: 0.7, techno: 0.7, soft: 0.5, corporate: 0.6 }, trackUpper: 1, trackMixed: -2 },
  { family: 'Roboto', css: 'Roboto, sans-serif', kind: 'sans', width: 'normal', heading: false, body: true, mood: { corporate: 0.5, clinical: 0.5 }, trackUpper: 1, trackMixed: -1 },
  { family: 'Open Sans', css: 'Open Sans, sans-serif', kind: 'sans', width: 'normal', heading: false, body: true, mood: { soft: 0.4, warm: 0.4, corporate: 0.4 }, trackUpper: 1, trackMixed: -1 },
  { family: 'PT Sans', css: 'PT Sans, sans-serif', kind: 'sans', width: 'normal', heading: false, body: true, mood: { warm: 0.4, retro: 0.3 }, trackUpper: 1, trackMixed: -1 },
  { family: 'PT Serif', css: 'PT Serif, serif', kind: 'serif', width: 'normal', heading: true, body: true, mood: { editorial: 0.6, warm: 0.5, corporate: 0.4 }, trackUpper: 1, trackMixed: -1 },
  { family: 'Lora', css: 'Lora, serif', kind: 'serif', width: 'normal', heading: true, body: true, mood: { editorial: 0.7, warm: 0.7, romantic: 0.6, organic: 0.6 }, trackUpper: 1, trackMixed: -1 },
  { family: 'Playfair Display', oldstyle: true, css: 'Playfair Display, serif', kind: 'serif', width: 'normal', heading: true, body: false, mood: { luxury: 0.9, editorial: 0.9, romantic: 0.7 }, trackUpper: 2, trackMixed: -2 },
  { family: 'Oswald', css: 'Oswald, sans-serif', kind: 'display', width: 'narrow', heading: true, body: false, mood: { bold: 0.8, rugged: 0.8, brutal: 0.7, corporate: 0.3 }, trackUpper: 1, trackMixed: -1 },
];

export const faceOf = (family: string): Face | undefined => FACES.find(face => face.family === family);
export const ref = (family: string, weight: 400 | 700 = 700): FamilyRef => ({ family, weight, source: 'bundled' });

/** Good body partners for each heading face (first is the safest). Keeps pairs deliberate: contrast of kind, never two lookalikes. */
export const BODY_PARTNERS: Record<string, readonly string[]> = {
  'Inter': ['Inter', 'Manrope', 'Lora'],
  'Montserrat': ['Open Sans', 'Inter', 'PT Serif'],
  'Manrope': ['Inter', 'Lora', 'Open Sans'],
  'PT Serif': ['PT Sans', 'Inter', 'Roboto'],
  'Lora': ['Inter', 'PT Sans', 'Manrope'],
  'Playfair Display': ['Inter', 'Lora', 'Manrope'],
  'Oswald': ['Inter', 'PT Sans', 'Roboto'],
};
