import { capHeight } from '../common';
import { mix } from '../theme';
import { bestTextOn } from '../../carousel-theme';
import type { Ground } from './colors';
import { grade, radiusFor, texture, motif, motifZone, signature, panorama, ghostNumeral, header, footer } from './chrome';
import { Frame, W, type Box, type Fit } from './frame';
import { drawFiller } from './filler';
import { archShape, ellipseShape, rectShape, starShape, surfaceWithHole, type Shape } from './shapes';

/** Descent of a text line below its baseline. */
export const descent = (size: number) => Math.round(size * 0.24);

// ---- surfaces and photo windows ----------------------------------------------------------------------------------------------------

export type WindowKind = 'rect' | 'arch' | 'circle' | 'pill' | 'ellipse';

/** A window shape in the DNA's shape language (radius token, arched or pill families change the default). */
export function windowShape(f: Frame, kind: WindowKind | 'auto', width: number, height: number): Shape {
  const family = f.dna.shape.family;
  const pick: WindowKind = kind === 'auto'
    ? (family === 'arched' ? 'arch' : family === 'pill' ? 'pill' : family === 'organic' ? 'ellipse' : family === 'geometric' ? 'circle' : 'rect')
    : kind;
  switch (pick) {
    case 'arch': return archShape(width, height, f.dna.shape.radius >= 999 ? 0 : Math.min(f.dna.shape.radius, 36));
    case 'circle': { const r = Math.min(width, height) / 2; return ellipseShape(r, r); }
    case 'ellipse': return ellipseShape(width / 2, height / 2);
    case 'pill': return rectShape(width, height, Math.min(width, height) / 2);
    default: return rectShape(width, height, radiusFor(f, Math.min(width, height)));
  }
}

/**
 * Paints the slide's surface in `ground` and opens a window for the photo (kind P) or the product card (kind C),
 * or art (kind S). Returns the window box. `shape` is placed at (x, y).
 */
export function surfaceWithWindow(f: Frame, shape: Shape | undefined, x: number, y: number, o: { ground?: Ground; art?: (box: Box, shape: Shape) => void; cardFill?: string; ink?: string } = {}) {
  const g = o.ground ?? f.g;
  if (f.photo) {
    grade(f);
    if (shape) f.path('bg-surface', surfaceWithHole(W, f.H, shape, x, y), 0, 0, { fill: g.bg, evenodd: true });
    // Without a window the photo is full-bleed and the archetype adds its own scrim.
  } else {
    f.rect('base', 0, 0, W, f.H, g.bg);
    if (shape && f.product) { f.productCard({ x, y, width: shape.width, height: shape.height }, Math.min(radiusFor(f, shape.height), 60), o.cardFill ?? '#FFFFFF'); }
    else if (shape) {
      // Art window: signal field with a numeral, a glyph or a pattern in it.
      f.path('deco-window', shape, x, y, { fill: f.pal.signal, fill2: mix(f.pal.signal, f.pal.deep, 0.7), angle: 135 });
      (o.art ?? ((box, s) => artFill(f, box, s)))({ x, y, width: shape.width, height: shape.height }, shape);
    }
  }
  return shape ? { x, y, width: shape.width, height: shape.height } : { x: 0, y: 0, width: W, height: f.H };
}

/** The largest size (at most `size`) at which `text` fits `maxWidth` in the numeral family. */
export function fitNumeral(f: Frame, text: string, family: string, size: number, maxWidth: number, ls = -0.04) {
  let s = size;
  const spacing = f.dna.type.numeralStyle === 'outline' ? Math.max(ls, 0.01) : ls;
  while (s > 60 && f.measure(family, 700, s, spacing * s)(text) > maxWidth) s -= 6;
  return s;
}

/** What fills an art window when there is no photo: the slide's figure, its number, the brand monogram or a shape motif (see filler.ts). */
export function artFill(f: Frame, box: Box, shape: Shape) {
  drawFiller(f, box, shape);
}

/** Full-bleed photo with a scrim (kind P), or a plain surface (S, C). Returns nothing; the archetype places its text on the scrim. */
export function fullBleed(f: Frame, o: { ground?: Ground; scrimFrom?: number; strength?: number; top?: boolean } = {}) {
  const g = o.ground ?? f.g;
  if (f.photo) {
    grade(f);
    const dark = f.dna.photo.scrim === 'veil' ? '#071018' : f.pal.night.bg;
    const strength = o.strength ?? 0.9, from = o.scrimFrom ?? f.H * 0.3, ramp = 380;
    if (f.dna.photo.scrim === 'veil') f.rect('scrim-veil', 0, 0, W, f.H, dark, { opacity: 0.45 });
    f.gradient('scrim', 0, from, W, ramp, dark, 0, strength, 'down');
    f.rect('scrim-base', 0, from + ramp - 1, W, f.H - from - ramp + 1, dark, { opacity: strength });
    if (o.top) f.gradient('scrim-top', 0, 0, W, 330, dark, 0.9, 0, 'down');
  } else {
    f.rect('base', 0, 0, W, f.H, g.bg);
  }
}

// ---- text blocks -------------------------------------------------------------------------------------------------------------------

export type HeadOptions = {
  x: number; top: number; wrap: number; bottom: number; align?: 'start' | 'middle' | 'end'; maxLines?: number; ground?: Ground;
  limit?: { display: number; large: number; medium: number }; floor?: number; fill?: string; stacked?: boolean; hollow?: boolean; opacity?: number;
};
export type Placed = { fit: Fit; firstBaseline: number; lastBaseline: number; bottom: number };

/** Headline sized by the DNA's class (largest that fits `bottom`), placed with its cap-top at `top`. */
export function headBlock(f: Frame, o: HeadOptions): Placed {
  const limit = o.limit ?? { display: 190, large: 130, medium: 92 };
  const from = limit[f.dna.type.headlineClass];
  const fits = f.headFits(o.wrap, o.maxLines ?? 5, from, o.floor ?? 48, { stacked: o.stacked });
  const fit = fits.find(c => c.size <= from && capHeight(c.size) + (c.lines.length - 1) * c.lh + descent(c.size) + o.top <= o.bottom);
  if (!fit) throw new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
  return emitHead(f, fit, o);
}

export function emitHead(f: Frame, fit: Fit, o: HeadOptions): Placed {
  const first = o.top + capHeight(fit.size);
  const last = first + (fit.lines.length - 1) * fit.lh;
  const x = o.align === 'middle' ? o.x + o.wrap / 2 : o.align === 'end' ? o.x + o.wrap : o.x;
  if (f.dna.signature === 'offset-echo') {
    f.text('deco-echo', f.headText, x + 9, first + 9, { size: fit.size, lh: fit.lh, weight: f.headWeight, fill: f.pal.signal, family: f.headFamily, ls: f.headLs(fit.size), anchor: o.align, wrap: fit.wrap, maxLines: 8, qa: 'decor', hollow: true, strokeWidth: 2.5, opacity: 0.9 });
  }
  f.addHeadline(fit, x, first, { wrap: fit.wrap, anchor: o.align, maxLines: Math.max(fit.lines.length, o.maxLines ?? 5), ground: o.ground, fill: o.fill, hollow: o.hollow, opacity: o.opacity });
  return { fit, firstBaseline: first, lastBaseline: last, bottom: last + descent(fit.size) };
}

export type BodyOptions = { x: number; top: number; wrap: number; bottom: number; align?: 'start' | 'middle' | 'end'; maxLines?: number; ground?: Ground; from?: number; to?: number; fill?: string };

export function bodyBlock(f: Frame, o: BodyOptions): Placed | undefined {
  if (!f.input.body.trim()) return undefined;
  const fits = f.bodyFits(o.wrap, o.maxLines ?? 6, o.from ?? 34, o.to ?? 26);
  const fit = fits.find(c => capHeight(c.size) + (c.lines.length - 1) * c.lh + descent(c.size) + o.top <= o.bottom);
  if (!fit) throw new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
  return emitBody(f, fit, o);
}

export function emitBody(f: Frame, fit: Fit, o: BodyOptions): Placed {
  const first = o.top + capHeight(fit.size);
  const last = first + (fit.lines.length - 1) * fit.lh;
  const x = o.align === 'middle' ? o.x + o.wrap / 2 : o.align === 'end' ? o.x + o.wrap : o.x;
  f.addBody(fit, x, first, { wrap: fit.wrap, anchor: o.align, maxLines: Math.max(fit.lines.length, o.maxLines ?? 6), fill: o.fill, ...(o.ground ? {} : {}) });
  return { fit, firstBaseline: first, lastBaseline: last, bottom: last + descent(fit.size) };
}

type StackOptions = { x: number; top: number; wrap: number; bottom: number; align?: 'start' | 'middle' | 'end'; ground?: Ground; limit?: HeadOptions['limit']; floor?: number; headLines?: number; bodyLines?: number; gap?: number; bodyWrap?: number; ctaHeight?: number; ctaGap?: number; stacked?: boolean; bodyFrom?: number; bodyTo?: number };

/** The sizes of a headline-over-body stack that fits between `top` and `bottom` (nothing is emitted). `height` runs from the headline cap-top to the end of the body. */
export function planStack(f: Frame, o: StackOptions) {
  const limit = o.limit ?? { display: 150, large: 110, medium: 80 };
  const from = limit[f.dna.type.headlineClass];
  const heads = f.headFits(o.wrap, o.headLines ?? 5, from, o.floor ?? 48, { stacked: o.stacked });
  const bodyWrap = o.bodyWrap ?? o.wrap;
  const bodies = f.bodyFits(bodyWrap, o.bodyLines ?? 6, o.bodyFrom ?? 34, o.bodyTo ?? 26);
  const gap = o.gap ?? 34;
  const cta = o.ctaHeight ? o.ctaHeight + (o.ctaGap ?? 40) : 0;
  const heightOf = (head: Fit, body: Fit | undefined) => {
    const headBottom = capHeight(head.size) + (head.lines.length - 1) * head.lh + descent(head.size);
    const bodyBottom = body ? headBottom + gap + capHeight(body.size) + (body.lines.length - 1) * body.lh + descent(body.size) : headBottom;
    return { headBottom, height: bodyBottom, total: bodyBottom + cta };
  };
  const { head, body } = f.fitPair(heads, bodies, (h, b) => o.top + heightOf(h, b).total <= o.bottom);
  return { head, body, bodyWrap, gap, ...heightOf(head, body) };
}

/**
 * Headline over body in one column: both sizes are chosen together so that the stack (and the optional CTA height below it)
 * ends above `bottom`. Returns the placements and the free y after the stack.
 */
export function stackBlock(f: Frame, o: StackOptions, plan = planStack(f, o)) {
  const { head, body, bodyWrap, gap } = plan;
  const placedHead = emitHead(f, head, { x: o.x, top: o.top, wrap: o.wrap, bottom: o.bottom, align: o.align, ground: o.ground, maxLines: o.headLines });
  const bodyTop = placedHead.bottom + gap;
  const placedBody = body ? emitBody(f, body, { x: o.x, top: bodyTop, wrap: bodyWrap, bottom: o.bottom, align: o.align, ground: o.ground, maxLines: o.bodyLines, fill: o.ground?.inkSoft }) : undefined;
  const end = (placedBody ?? placedHead).bottom;
  return { head: placedHead, body: placedBody, end, ctaTop: end + (o.ctaGap ?? 40) };
}

/** A card floating on the surface: a shadow in the DNA's style, then the card (a container for the layout QA). */
export function cardSurface(f: Frame, box: Box, ground: Ground, rx: number, o: { id?: string } = {}) {
  const id = o.id ?? 'card', shadow = f.dna.shape.shadow;
  const dark = f.g.dark;
  if (shadow === 'hard-offset') f.rect(`deco-${id}-shadow`, box.x + 12, box.y + 12, box.width, box.height, f.pal.signal, { rx });
  else if (shadow === 'soft' || shadow === 'glass') for (let k = 3; k >= 1; k--) f.rect(`deco-${id}-shadow`, box.x - k * 5, box.y + k * 12, box.width + k * 10, box.height, '#000000', { rx: rx + k * 5, opacity: dark ? 0.1 : 0.05 });
  f.rect(id, box.x, box.y, box.width, box.height, ground.bg, { rx, qa: 'container' });
  if (shadow === 'none' && dark !== ground.dark) f.rect(`deco-${id}-edge`, box.x, box.y, box.width, 4, f.pal.signal, { rx: Math.min(rx, 2) });
}

/** The signature move in the free space below the copy (skipped when less than `height` is left above the footer). */
export function signatureBelow(f: Frame, x: number, y: number, o: { width?: number; height?: number; ground?: Ground } = {}) {
  const height = o.height ?? 150;
  if (y + height > f.windowBottom) return;
  signature(f, { x, y, width: o.width ?? 220, height }, { ground: o.ground });
}

export { header, footer, texture, motif, motifZone, signature, panorama, ghostNumeral, radiusFor, bestTextOn, starShape };
