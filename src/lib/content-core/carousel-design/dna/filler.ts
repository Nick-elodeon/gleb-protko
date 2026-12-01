import { capHeight } from '../common';
import type { Frame, Box } from './frame';
import { Rng, seedNumber } from './seed';
import { ellipseShape, rectShape, type Shape } from './shapes';
import type { Dna } from './types';

/**
 * What fills a big art window when the slide has no photo and no product card. Never a generic glyph: the slide's own number, a figure
 * from its copy («14 мес»), the brand monogram, or a purposeful shape motif. The kind rotates by slide position so that two
 * neighbouring slides never carry the same filler (and a copy without a figure falls back to a kind that differs from both neighbours).
 */
export type FillerKind = 'figure' | 'numeral' | 'monogram' | 'motif';
export const FILLER_KINDS: readonly FillerKind[] = ['figure', 'numeral', 'monogram', 'motif'];

const FOCAL_KIND: Record<string, FillerKind | undefined> = { numeral: 'numeral', initial: 'monogram', shape: 'motif', type: 'figure' };

/** The brand's own rotation: the DNA's focal choice first, the rest in a seeded order. */
export function fillerOrder(dna: Dna): FillerKind[] {
  const first = FOCAL_KIND[dna.composition.focal];
  const rest = new Rng(seedNumber(`${dna.seed}:filler`)).shuffle(FILLER_KINDS.filter(kind => kind !== first));
  return first ? [first, ...rest] : rest;
}

/** The kind for slide `index`: the rotation's turn, or (a figure is wanted but the copy has none) the kind two places on, which differs from both neighbours. */
export function fillerKindAt(order: readonly FillerKind[], index: number, hasFigure: boolean): FillerKind {
  const turn = order[index % order.length];
  return turn === 'figure' && !hasFigure ? order[(index + 2) % order.length] : turn;
}

export type KeyFigure = { value: string; unit?: string };
const FIGURE = /(\d{1,3}(?:[\s ]\d{3})+|\d+)([.,]\d{1,2})?(?:[\s ]*(%|€|\$|£|\p{L}{1,10}))?/u;

/** The first number of the copy with the word or sign that follows it: «14 месяцев», «24,90 €», «40 Вт», «86 000 евро». Headline first, then body. */
export function keyFigure(...texts: string[]): KeyFigure | undefined {
  for (const raw of texts) {
    // A number the headline already opens with is set big by the headline itself: the window does not repeat it.
    const text = (raw ?? '').replace(/^\s*\d{1,3}(?![\d])[.,]?\s*/u, '');
    const found = FIGURE.exec(text);
    if (!found) continue;
    const value = `${found[1].replace(/\s+/gu, ' ')}${found[2] ?? ''}`;
    if (value.replace(/\D/gu, '').length > 7) continue;
    return { value, ...(found[3] ? { unit: found[3] } : {}) };
  }
  return undefined;
}

/** The kind this slide uses (pure: also used by the tests). */
export function fillerFor(f: Frame): { kind: FillerKind; figure?: KeyFigure } {
  const figure = keyFigure(f.input.headline, f.input.body);
  return { kind: fillerKindAt(fillerOrder(f.dna), f.index, Boolean(figure)), ...(figure ? { figure } : {}) };
}

/** Largest size (at most `size`) at which `text` fits `maxWidth`. */
function fit(f: Frame, text: string, family: string, size: number, maxWidth: number, ls: number) {
  let s = size;
  const spacing = f.dna.type.numeralStyle === 'outline' ? Math.max(ls, 0.01) : ls;
  while (s > 40 && f.measure(family, 700, s, spacing * s)(text) > maxWidth) s -= 6;
  return s;
}

/** Quiet outlines of the window's own shape echoing inwards: they carry a wide window (a pill is twice as wide as it is high) so its middle glyph never floats in plain colour. */
function echoContours(f: Frame, box: Box, ink: string) {
  const roundish = f.dna.shape.family === 'pill' || f.dna.shape.family === 'arched';
  [0.93, 0.78, 0.63].forEach((t, k) => {
    const w = box.width * t, h = box.height * t;
    const shape = roundish ? rectShape(w, h, Math.min(w, h) / 2) : ellipseShape(w / 2, h / 2);
    f.path('deco-art-echo', shape, box.x + (box.width - w) / 2, box.y + (box.height - h) / 2, { stroke: ink, strokeWidth: 3, opacity: 0.26 - k * 0.07 });
  });
}

export function drawFiller(f: Frame, box: Box, _shape: Shape) {
  const { kind, figure } = fillerFor(f);
  const ink = f.pal.onSignal, cx = box.x + box.width / 2, cy = box.y + box.height / 2, size = Math.min(box.width, box.height);
  if (box.width / box.height > 1.2 && kind !== 'motif') echoContours(f, box, ink);
  const style = f.dna.type.numeralStyle;
  const numFamily = f.lining(style === 'serif-italic' ? (f.accentFamily ?? f.headFamily) : f.headFamily);
  const hollow = style === 'outline';

  if (kind === 'figure' && figure) {
    const unit = figure.unit ? (f.caps ? figure.unit.toUpperCase() : figure.unit) : undefined;
    const fs = fit(f, figure.value, numFamily, Math.min(size * 0.7, 440), box.width * 0.84, -0.04);
    const us = unit ? Math.max(26, Math.min(64, Math.round(fs * 0.17))) : 0;
    const total = capHeight(fs) + (unit ? us * 1.5 : 0), top = cy - total / 2;
    f.text('deco-art-figure', figure.value, cx, top + capHeight(fs), { size: fs, weight: 700, fill: ink, family: numFamily, anchor: 'middle', ls: -fs * 0.04, qa: 'decor', hollow, strokeWidth: 4, opacity: style === 'ghost' ? 0.55 : 1 });
    if (unit) f.text('deco-art-figure-unit', unit, cx, top + capHeight(fs) + us * 1.5, { size: us, weight: 700, fill: ink, family: f.headFamily, anchor: 'middle', ls: Math.round(us * 0.18), wrap: Math.round(box.width * 0.9), maxLines: 1, qa: 'decor' });
    return;
  }

  if (kind === 'numeral') {
    const numeral = f.numeral ?? String(f.index + 1).padStart(2, '0');
    const fs = fit(f, numeral, numFamily, Math.min(size * 0.8, 520), box.width * 0.86, -0.04);
    f.text('deco-art-numeral', numeral, cx, cy + capHeight(fs) / 2, { size: fs, weight: 700, fill: ink, family: numFamily, anchor: 'middle', ls: -fs * 0.04, qa: 'decor', hollow, strokeWidth: 4, opacity: style === 'ghost' ? 0.35 : 1 });
    return;
  }

  if (kind === 'monogram') {
    const initial = (f.input.brandName.trim()[0] ?? 'A').toUpperCase();
    const fs = Math.min(520, size * 0.8), r = size * 0.4;
    f.path('deco-art-ring', ellipseShape(r, r), cx - r, cy - r, { stroke: ink, strokeWidth: 3, opacity: 0.45 });
    f.text('deco-art-initial', initial, cx, cy + capHeight(fs) / 2, { size: fs * 0.74, weight: 700, fill: ink, family: f.accentFamily ?? f.headFamily, anchor: 'middle', qa: 'decor', opacity: 0.95 });
    return;
  }

  // Shape motif in the DNA's shape language: contours of the window's own kind, echoing inwards (soft families), or a measured grid with a dial (technical ones).
  const rng = new Rng(seedNumber(`${f.dna.seed}:motif:${f.index}`));
  const technical = f.dna.shape.family === 'sharp' || f.dna.shape.family === 'technical' || f.dna.shape.family === 'geometric';
  if (technical) {
    const inset = size * 0.1, w = box.width - 2 * inset, h = box.height - 2 * inset;
    f.pattern('deco-art-grid', 'grid', { x: box.x + inset, y: box.y + inset, width: w, height: h }, ink, Math.round(size / 8), { weight: 2, opacity: 0.28 });
    const r = size * (0.2 + rng.range(0, 0.08));
    for (const k of [1, 0.62, 0.28]) f.path('deco-art-dial', ellipseShape(r * k, r * k), cx - r * k, cy - r * k, k > 0.3 ? { stroke: ink, strokeWidth: 4, opacity: 0.8 } : { fill: ink, opacity: 0.95 });
  } else {
    const steps = 4;
    for (let k = 0; k < steps; k++) {
      const t = 1 - k * 0.22, w = box.width * 0.8 * t, h = box.height * 0.76 * t;
      const shape = f.dna.shape.family === 'pill' || f.dna.shape.family === 'arched' ? rectShape(w, h, Math.min(w, h) / 2) : ellipseShape(w / 2, h / 2);
      f.path('deco-art-contour', shape, cx - w / 2, cy - h / 2, { stroke: ink, strokeWidth: 3 + k, opacity: 0.6 - k * 0.1 });
    }
    const dot = size * 0.07;
    f.path('deco-art-core', ellipseShape(dot, dot), cx - dot, cy - dot, { fill: ink, opacity: 0.9 });
  }
}
