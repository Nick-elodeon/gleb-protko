import type { Dna } from './types';

/** Axes of the uniqueness distance, with their weights (PLAN-UNIQUE 3.6). The distance is scaled so the maximum is 20. */
export const AXES: ReadonlyArray<{ key: string; weight: number; read: (dna: Dna) => string | number | boolean }> = [
  { key: 'archetype', weight: 4, read: d => d.composition.archetype },
  { key: 'mirror', weight: 1, read: d => d.composition.mirror },
  { key: 'heading', weight: 1.5, read: d => d.type.heading.family },
  { key: 'body', weight: 1, read: d => d.type.body.family },
  { key: 'scheme', weight: 2, read: d => d.color.scheme },
  { key: 'shape', weight: 2, read: d => d.shape.family },
  { key: 'signature', weight: 2, read: d => d.signature },
  { key: 'motif', weight: 1.5, read: d => d.motif.kind === 'glyph' ? `glyph:${d.motif.glyph}` : d.motif.kind },
  { key: 'photo-grade', weight: 0.75, read: d => d.photo.grade },
  { key: 'photo-window', weight: 0.75, read: d => d.photo.window },
  { key: 'numbering', weight: 1, read: d => d.chrome.numbering },
  { key: 'cta', weight: 1, read: d => d.chrome.cta },
  { key: 'accent', weight: 1, read: d => d.type.accentStyle },
  { key: 'rhythm', weight: 0.75, read: d => d.composition.rhythm },
  { key: 'panorama', weight: 0.75, read: d => d.composition.panorama },
  { key: 'texture', weight: 1, read: d => d.motif.texture },
  { key: 'grid', weight: 1, read: d => d.composition.margin >= 96 ? 'wide' : d.composition.margin <= 72 ? 'tight' : 'mid' },
];

const TOTAL = AXES.reduce((sum, axis) => sum + axis.weight, 0);

export type DnaVector = Array<string | number | boolean>;
export const vectorOf = (dna: Dna): DnaVector => AXES.map(axis => axis.read(dna));

/** Weighted number of differing axes, scaled to 0..20. */
export function distance(a: Dna | DnaVector, b: Dna | DnaVector): number {
  const va = Array.isArray(a) ? a : vectorOf(a), vb = Array.isArray(b) ? b : vectorOf(b);
  let sum = 0;
  AXES.forEach((axis, i) => { if (va[i] !== vb[i]) sum += axis.weight; });
  return Math.round(sum / TOTAL * 20 * 100) / 100;
}

export const MIN_BRAND_DISTANCE = 8;
export const MIN_TEMPLATE_DISTANCE = 6;
