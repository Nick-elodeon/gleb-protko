import { ellipsize } from '../../common';
import { mix } from '../../theme';
import { cta, footer, ghostNumeral, header, panorama, signature, texture } from '../chrome';
import type { Ground } from '../colors';
import { Frame, W } from '../frame';
import { artFill, planStack, signatureBelow, stackBlock } from '../parts';
import { surfaceWithHole, tiltedRect } from '../shapes';
import { withHole } from './shared';

const PAPER = '#FBF7EE', PAPER_INK = '#2A2622', TAPE = '#E4D3A6';

type Sheet = { cx: number; cy: number; w: number; h: number; tilt: number; bd: number; foot: number };

/** A print (a polaroid): paper border on all sides, a deeper one at the foot, turned by `tilt` degrees about its centre. */
function geometry(s: Sheet, radius: number) {
  const a = s.tilt * Math.PI / 180;
  const outer = tiltedRect(s.w, s.h, radius, s.tilt);
  const iw = s.w - 2 * s.bd, ih = s.h - s.bd - s.foot;
  const off = (s.bd - s.foot) / 2;
  const icx = s.cx - off * Math.sin(a), icy = s.cy + off * Math.cos(a);
  const inner = tiltedRect(iw, ih, Math.min(radius, 6), s.tilt);
  return { outer, ox: s.cx - outer.width / 2, oy: s.cy - outer.height / 2, inner, ix: icx - inner.width / 2, iy: icy - inner.height / 2, iw, ih, icx, icy };
}

/** The largest print whose turned outline fits the area (and `maxW`), centred in it. */
function fitSheet(o: { top: number; bottom: number; cx: number; maxW: number; maxH?: number; ratio: number; tilt: number; bd: number; foot: number }): Sheet & { bw: number; bh: number } {
  const a = Math.abs(o.tilt) * Math.PI / 180, sin = Math.sin(a), cos = Math.cos(a);
  const avail = Math.min(o.bottom - o.top, o.maxH ?? 9999);
  let h = avail / (cos + o.ratio * sin), w = h * o.ratio;
  const bw = w * cos + h * sin;
  if (bw > o.maxW) { const k = o.maxW / bw; h *= k; w *= k; }
  h = Math.floor(h); w = Math.floor(w);
  return { cx: o.cx, cy: o.top + (o.bottom - o.top) / 2, w, h, tilt: o.tilt, bd: o.bd, foot: o.foot, bw: w * cos + h * sin, bh: h * cos + w * sin };
}

/**
 * A framed print (a polaroid) lying on a coloured table: paper border, a taped corner, a shadow, the copy set beneath it like a caption.
 * Without a photo the print holds the slide's signal art; a product sits on the print as a white card. Hero and closing lie on the signal
 * field, the inside slides on the brand surface; each variant lays the print differently (centred, in a column, under the copy, stacked).
 */
export function framePrint(f: Frame) {
  const M = f.M, flip = f.dna.composition.mirror, full = W - 2 * M, v = f.variant;
  const table: Ground = v === 'hero' || v === 'closing' ? f.pal.field : f.g;
  f.g = table;
  const g = table;
  const ctaH = f.cta ? 76 : 0;
  const hard = f.dna.shape.shadow === 'hard-offset';
  const sharp = f.dna.shape.family === 'sharp' || f.dna.shape.family === 'technical';
  const rad = sharp ? 2 : Math.min(f.dna.shape.radius, 12);
  const sign = (flip ? -1 : 1) * (f.index % 2 ? -1 : 1);
  const photoMode = f.photo;
  const gapT = 46;
  const pad2 = (i: number) => String(i).padStart(2, '0');
  const limit = v === 'hero' ? { display: 108, large: 92, medium: 76 } : v === 'closing' ? { display: 104, large: 90, medium: 76 } : { display: 106, large: 90, medium: 76 };
  const stackOpts = { x: M, wrap: full, limit, headLines: 4, bodyLines: 4, gap: 26, ctaHeight: ctaH, ctaGap: 30, bodyWrap: Math.min(full, 820), bodyFrom: 32, bodyTo: 26, stacked: false } as const;

  /** Everything the print is made of, from the table to the tape, in drawing order. */
  const lay = (front: Sheet, o: { back?: boolean; tapes: 'top' | 'corners'; caption: string; tint?: boolean }) => {
    const geo = geometry(front, rad);
    const base = photoMode ? surfaceWithHole(W, f.H, geo.inner, geo.ix, geo.iy) : undefined;
    if (base) f.path('bg-surface', base, 0, 0, { fill: g.bg, evenodd: true }); else f.rect('base', 0, 0, W, f.H, g.bg);
    const sheet = (id: string, s: Sheet, fill: string, shadow: boolean) => {
      const sg = geometry(s, rad);
      if (shadow) {
        const dx = hard ? 12 : 8, dy = hard ? 12 : 16;
        const sh = photoMode ? withHole(sg.outer, { x: sg.ox + dx, y: sg.oy + dy }, geo.inner, geo.ix, geo.iy) : sg.outer;
        f.path(`deco-${id}-shadow`, sh, sg.ox + dx, sg.oy + dy, { fill: hard ? g.ink : '#000000', opacity: hard ? 1 : g.dark ? 0.4 : 0.2, evenodd: photoMode });
      }
      const paper = photoMode ? withHole(sg.outer, { x: sg.ox, y: sg.oy }, geo.inner, geo.ix, geo.iy) : sg.outer;
      f.path(id, paper, sg.ox, sg.oy, { fill, evenodd: photoMode });
    };
    if (o.back) sheet('deco-sheet-back', { ...front, w: front.w + 56, h: front.h + 56, tilt: front.tilt - Math.sign(front.tilt || 1) * 6, bd: front.bd + 28 }, mix(PAPER, '#8A7F6A', 0.18), true);
    sheet('deco-sheet', front, PAPER, true);
    if (!photoMode) {
      if (f.product) f.productCard({ x: geo.icx - geo.iw / 2, y: geo.icy - geo.ih / 2, width: geo.iw, height: geo.ih }, 6, '#FFFFFF');
      else {
        f.path('deco-window', geo.inner, geo.ix, geo.iy, { fill: f.pal.signal, fill2: mix(f.pal.signal, f.pal.deep, 0.7), angle: 135 });
        const inset = 14 + Math.abs(front.tilt) * 3;
        artFill(f, { x: geo.icx - geo.iw / 2 + inset, y: geo.icy - geo.ih / 2 + inset, width: geo.iw - 2 * inset, height: geo.ih - 2 * inset }, geo.inner);
      }
    }
    texture(f, undefined, g); panorama(f);
    // the caption written on the foot of the print
    if (front.foot >= 64) {
      const a = front.tilt * Math.PI / 180, fy = front.h / 2 - front.foot / 2;
      const px = front.cx - fy * Math.sin(a), py = front.cy + fy * Math.cos(a), size = Math.max(20, Math.min(32, Math.round(front.foot * 0.3)));
      const room = front.w - 2 * front.bd - 10, ls = 3;
      // a name too long for the foot is replaced by the counter rather than cut short
      const fits = f.measure(f.headFamily, 700, size, ls)(o.caption) <= room;
      const label = fits ? o.caption : ellipsize(`${pad2(f.index + 1)} / ${pad2(f.total)}`, room, f.measure(f.headFamily, 700, size, ls));
      f.text('deco-print-caption', label, px, py + size * 0.36, { size, weight: 700, fill: PAPER_INK, family: f.headFamily, anchor: 'middle', ls, opacity: 0.72, rotate: { deg: front.tilt, cx: px, cy: py }, qa: 'decor' });
    }
    // tape: one strip over the top edge, or two across opposite corners
    const a = front.tilt * Math.PI / 180, sin = Math.sin(a), cos = Math.cos(a);
    const at = (rx: number, ry: number) => ({ x: front.cx + rx * cos - ry * sin, y: front.cy + rx * sin + ry * cos });
    const tape = (p: { x: number; y: number }, w: number, deg: number) => f.rect('deco-opt-tape', p.x - w / 2, p.y - 21, w, 42, TAPE, { rotate: { deg, cx: p.x, cy: p.y }, opacity: 0.9, qa: 'obstacle' });
    if (o.tapes === 'top') tape(at(0, -front.h / 2 + 4), Math.min(170, front.w * 0.4), front.tilt * 0.4 - 4 * sign);
    else { tape(at(-front.w / 2 + 8, -front.h / 2 + 8), 130, -42); tape(at(front.w / 2 - 8, front.h / 2 - 8), 130, -42); }
    return geo;
  };

  const sheetBox = (s: Sheet & { bw: number; bh: number }) => ({ left: s.cx - s.bw / 2, right: s.cx + s.bw / 2, top: s.cy - s.bh / 2, bottom: s.cy + s.bh / 2 });

  if (v === 'hero' || v === 'closing') {
    const closing = v === 'closing';
    const printTop = f.top + 14, minH = f.geo.pick(closing ? 340 : 420, closing ? 250 : 290, closing ? 340 : 420);
    const plan = planStack(f, { ...stackOpts, top: printTop + minH + gapT, bottom: f.bottom });
    const textTop = f.bottom - plan.total;
    const tilt = f.product ? 0 : (closing ? 3.2 : 3.4) * sign;
    const sheet = fitSheet({ top: printTop, bottom: textTop - gapT, cx: W / 2 + (flip ? -1 : 1) * (closing ? 0 : 20), maxW: Math.min(full - 40, closing ? 600 : 700), maxH: f.geo.sy(closing ? 600 : 760), ratio: closing ? 0.9 : 0.84, tilt, bd: 26, foot: closing ? 88 : 104 });
    lay(sheet, { back: closing, tapes: closing ? 'top' : 'corners', caption: closing ? f.input.brandName.toUpperCase() : `${pad2(f.index + 1)} / ${pad2(f.total)}` });
    header(f);
    const box = sheetBox(sheet);
    signature(f, { x: flip ? box.left - 20 : box.right - 130, y: box.bottom - 130, width: 150, height: 150 });
    const stack = stackBlock(f, { ...stackOpts, top: textTop, bottom: f.bottom }, plan);
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, maxWidth: full });
    footer(f);
    return;
  }

  if (v === 'bodyA') {
    // The print stands in a column on one side, the caption runs beside it.
    const printTop = f.top + 14, printBottom = f.geo.by(1150);
    const colFor = (c: number) => {
      const colW = Math.round(full * c), tw = full - colW - 48;
      try { planStack(f, { ...stackOpts, wrap: tw, bodyWrap: tw, limit: { display: 96, large: 84, medium: 70 }, headLines: 8, bodyLines: 9, top: printTop + 24, bottom: f.bottom, floor: 36 }); return true; } catch { return false; }
    };
    const frac = [0.5, 0.44, 0.38, 0.32, 0.28].find(colFor) ?? 0.28;
    const colW = Math.round(full * frac), tw = full - colW - 48;
    const tilt = f.product ? 0 : 2.6 * sign;
    const sheet = fitSheet({ top: printTop, bottom: printBottom, maxH: f.geo.sy(820), cx: flip ? W - M - colW / 2 : M + colW / 2, maxW: colW - 70, ratio: 0.66, tilt, bd: 24, foot: 84 });
    // aligned with the top of the column (the caption starts level with the print)
    sheet.cy = printTop + sheet.bh / 2 + 6 + Math.max(0, (printBottom - printTop - sheet.bh) * 0.25);
    lay(sheet, { back: true, tapes: 'top', caption: `${pad2(f.index + 1)} / ${pad2(f.total)}` });
    header(f, { x: flip ? M : M + colW + 48, width: tw });
    const tx = flip ? M : M + colW + 48;
    const textTop = Math.max(f.top + 24, sheetBox(sheet).top + 26);
    const stack = stackBlock(f, { ...stackOpts, x: tx, wrap: tw, bodyWrap: tw, limit: { display: 96, large: 84, medium: 70 }, headLines: 8, bodyLines: 9, top: textTop, bottom: f.bottom, floor: 36 });
    f.rect('deco-bar', tx, stack.head.firstBaseline - stack.head.fit.size * 0.82 - 34, 84, 8, g.deco);
    if (ctaH) cta(f, tx, stack.ctaTop, { height: ctaH - 4, size: 25, maxWidth: tw });
    signatureBelow(f, tx, (ctaH ? stack.ctaTop + ctaH : stack.end) + 30, { width: Math.min(tw, 210) });
    ghostNumeral(f, { x: flip ? 520 : 980, y: f.geo.by(1130), size: 340 });
    footer(f, { x: M });
    return;
  }

  // bodyB: the caption leads, a wide print lies beneath it.
  const textTop = f.top + 24, minH = 300;
  const plan = planStack(f, { ...stackOpts, top: textTop, bottom: f.bottom - minH - gapT });
  const areaTop = textTop + plan.total + gapT;
  const tilt = f.product ? 0 : 1.9 * sign;
  const sheet = fitSheet({ top: areaTop, bottom: f.geo.by(1166), maxH: f.geo.sy(640), cx: W / 2, maxW: full - 10, ratio: 1.26, tilt, bd: 24, foot: 76 });
  lay(sheet, { tapes: 'top', caption: `${pad2(f.index + 1)} / ${pad2(f.total)}` });
  header(f);
  const stack = stackBlock(f, { ...stackOpts, top: textTop, bottom: f.bottom }, plan);
  if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, maxWidth: full });
  footer(f);
}
