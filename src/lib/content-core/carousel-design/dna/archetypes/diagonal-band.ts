import { capHeight } from '../../common';
import { mix } from '../../theme';
import { cta, footer, header, panorama, signature, texture } from '../chrome';
import type { Ground } from '../colors';
import { Frame, W } from '../frame';
import { artFill, planStack, stackBlock } from '../parts';
import { surfaceWithHole } from '../shapes';
import { polyShape, withHole, type Pt } from './shared';

type Band = { top: (x: number) => number; bot: (x: number) => number };

/**
 * A band whose edges run at a slope across the whole width, laid round a text block that stays horizontal: `sigma` 1 rises to the right,
 * -1 falls. The band is `pad` clear of the block on every side, so the copy always sits on the solid colour.
 */
function makeBand(o: { ya: number; yb: number; x0: number; x1: number; pad: number; s: number; sigma: 1 | -1 }): Band {
  const { ya, yb, x0, x1, pad, s } = o;
  return o.sigma > 0
    ? { top: x => ya - pad - s * (x - x0), bot: x => yb + pad + s * (x1 - x) }
    : { top: x => ya - pad + s * (x - x1), bot: x => yb + pad + s * (x - x0) };
}

/**
 * A slanted band of the signal colour carries the headline: the text stays horizontal, the band is a polygon laid round it, and a picture
 * (or the signal art, or a product card) fills the cut-off field next to it. The cover has the picture above a rising band, the inside
 * slides a band at the top (picture below) or a band across the middle with the picture slanted into it, the closing a plate that
 * bleeds off the bottom.
 */
export function diagonalBand(f: Frame) {
  const M = f.M, flip = f.dna.composition.mirror, full = W - 2 * M, v = f.variant, H = f.H;
  const base: Ground = f.g;
  const field: Ground = f.pal.field;
  const ctaH = f.cta ? 76 : 0;
  const pad = 42;
  const sigmaHero: 1 | -1 = flip ? -1 : 1;
  const deco = base.deco;
  const minPic = 250;

  /** The first of `tries` for which `fit` does not run out of room (the last one is let through to throw). */
  const firstFit = <T,>(tries: readonly number[], fit: (t: number) => T): T => { for (let i = 0; i < tries.length - 1; i++) { try { return fit(tries[i]); } catch { /* narrower picture, next */ } } return fit(tries[tries.length - 1]); };

  const widthOf = (plan: ReturnType<typeof planStack>) => {
    const mh = f.measure(f.headFamily, f.headWeight, plan.head.size, f.headLs(plan.head.size));
    const mb = f.measure(f.bodyFamily, 400, plan.body?.size ?? 28, 0);
    const wh = Math.max(...plan.head.lines.map(l => mh(l)));
    const wb = plan.body ? Math.max(...plan.body.lines.map(l => mb(l))) : 0;
    return Math.ceil(Math.max(wh, wb, ctaH ? 440 : 0)) + 10;
  };

  /** The picture region: paints the surface (with the photo showing through the region) and what stands in for the photo. */
  const surface = (region: Pt[], inscribed: { x: number; y: number; width: number; height: number }, onBand?: Ground) => {
    const poly = polyShape(region);
    if (f.photo) f.path('bg-surface', surfaceWithHole(W, H, poly.shape, poly.x, poly.y), 0, 0, { fill: base.bg, evenodd: true });
    else f.rect('base', 0, 0, W, H, base.bg);
    return { poly, paint: () => {
      if (f.photo) return;
      if (f.product) f.productCard(inscribed, 36);
      else {
        f.path('deco-window', poly.shape, poly.x, poly.y, { fill: onBand ? f.pal.signal : f.pal.signal, fill2: mix(f.pal.signal, f.pal.deep, 0.7), angle: 135 });
        artFill(f, inscribed, poly.shape);
      }
    } };
  };

  const bandPath = (b: Band, bleed: boolean, fill: string, hole?: { poly: ReturnType<typeof polyShape> }) => {
    const pts: Pt[] = [[0, b.top(0)], [W, b.top(W)], [W, bleed ? H : b.bot(W)], [0, bleed ? H : b.bot(0)]];
    const poly = polyShape(pts);
    const shape = hole ? withHole(poly.shape, poly, hole.poly.shape, hole.poly.x, hole.poly.y) : poly.shape;
    f.path('deco-band', shape, poly.x, poly.y, { fill, evenodd: Boolean(hole) });
  };

  /** A thin stripe running along an edge of the band, `gap` px clear of it. */
  const stripe = (edge: (x: number) => number, dir: 1 | -1, gap: number, thick: number, color: string) => {
    const a = edge(0) + dir * gap, b = edge(W) + dir * gap;
    const pts: Pt[] = [[0, a], [W, b], [W, b + dir * thick], [0, a + dir * thick]];
    f.path('deco-stripe', polyShape(pts).shape, polyShape(pts).x, polyShape(pts).y, { fill: color });
  };

  const limitFor = (variant: typeof v) => variant === 'hero' ? { display: 118, large: 98, medium: 80 } : variant === 'closing' ? { display: 112, large: 94, medium: 78 } : { display: 104, large: 88, medium: 74 };
  const stackBase = (wrap: number) => ({ x: M, wrap, ground: field, limit: limitFor(v), headLines: 4, bodyLines: 4, gap: 24, ctaHeight: ctaH, ctaGap: 28, bodyWrap: Math.min(wrap, 760), bodyFrom: 32, bodyTo: 26, stacked: false, floor: 34 });

  // ---- cover and closing: the picture above, the band below -------------------------------------------------------------------------
  if (v === 'hero' || v === 'closing') {
    const closing = v === 'closing';
    const s = Math.tan((closing ? 8 : 5.5) * Math.PI / 180), sigma: 1 | -1 = closing ? (flip ? 1 : -1) : sigmaHero;
    const wrap = Math.round(full * (closing ? 0.9 : 0.88)), picTop = f.top - 6;
    const limit = closing ? f.bottom : f.geo.by(1186);
    const probeWrap = makeBand({ ya: 0, yb: 0, x0: M, x1: M + wrap, pad, s, sigma });
    const drop = closing ? 0 : Math.max(probeWrap.bot(0), probeWrap.bot(W));
    const topMin = Math.min(probeWrap.top(0), probeWrap.top(W));
    const bottomText = closing ? f.bottom : limit - drop;
    const opts = stackBase(wrap);
    const plan = firstFit([minPic, 190, 130, 80], keep => planStack(f, { ...opts, top: 0, bottom: bottomText + topMin - picTop - keep - 34 }));
    const textW = Math.min(wrap, widthOf(plan));
    const band0 = makeBand({ ya: 0, yb: 0, x0: M, x1: M + textW, pad, s, sigma });
    const yb = closing ? f.bottom : limit - Math.max(band0.bot(0), band0.bot(W));
    const ya = yb - plan.total;
    const band = makeBand({ ya, yb, x0: M, x1: M + textW, pad, s, sigma });
    const edge = (x: number) => band.top(x) - 34;
    const region: Pt[] = [[0, picTop], [W, picTop], [W, edge(W)], [0, edge(0)]];
    const bottomY = Math.min(edge(0), edge(W));
    const box = { x: M, y: picTop + 16, width: full, height: Math.max(120, bottomY - picTop - 32) };
    const pic = surface(region, box);
    pic.paint();
    bandPath(band, closing, field.bg);
    stripe(band.top, -1, 10, 14, deco);
    texture(f, undefined, base); panorama(f);
    header(f, { ink: base.ink });
    signature(f, { x: sigma > 0 ? W - M - 150 : M, y: picTop + 18, width: 150, height: 150 });
    if (closing) f.g = field;
    const stack = stackBlock(f, { ...opts, top: ya, bottom: yb }, plan);
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, ground: field, maxWidth: textW });
    footer(f, closing ? { ink: field.ink } : undefined);
    return;
  }

  // ---- bodyA: the band at the top, the picture below it ------------------------------------------------------------------------------
  if (v === 'bodyA') {
    const s = Math.tan(5 * Math.PI / 180), sigma: 1 | -1 = (sigmaHero * -1) as 1 | -1;
    const wrap = Math.round(full * 0.9);
    const probeWrap = makeBand({ ya: 0, yb: 0, x0: M, x1: M + wrap, pad, s, sigma });
    const ya = f.top - 4 - Math.min(probeWrap.top(0), probeWrap.top(W));
    const drop = Math.max(probeWrap.bot(0), probeWrap.bot(W));
    const opts = stackBase(wrap);
    const plan = firstFit([minPic, 190, 130, 80], keep => planStack(f, { ...opts, top: 0, bottom: f.windowBottom - keep - 40 - drop - ya }));
    const textW = Math.min(wrap, widthOf(plan));
    const band0 = makeBand({ ya: 0, yb: 0, x0: M, x1: M + textW, pad, s, sigma });
    const yaFinal = f.top - 4 - Math.min(band0.top(0), band0.top(W));
    const yb = yaFinal + plan.total;
    const band = makeBand({ ya: yaFinal, yb, x0: M, x1: M + textW, pad, s, sigma });
    const edge = (x: number) => band.bot(x) + 34;
    const WB = f.windowBottom;
    const region: Pt[] = [[0, edge(0)], [W, edge(W)], [W, WB], [0, WB]];
    const topY = Math.max(edge(0), edge(W));
    const box = { x: M, y: topY + 16, width: full, height: Math.max(120, WB - topY - 32) };
    const pic = surface(region, box);
    pic.paint();
    bandPath(band, false, field.bg);
    stripe(band.bot, 1, 10, 14, deco);
    texture(f, undefined, base); panorama(f);
    header(f, { ink: base.ink });
    const stack = stackBlock(f, { ...opts, top: yaFinal, bottom: yb }, plan);
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, ground: field, maxWidth: textW });
    signature(f, { x: sigma > 0 ? M : W - M - 150, y: WB - 170, width: 150, height: 150 });
    footer(f);
    return;
  }

  // ---- bodyB: a band across the middle; copy on its left, the picture slanted into its right; a poster numeral above ------------------------
  {
    const s = Math.tan(6.5 * Math.PI / 180), sigma = sigmaHero;
    const bandGround: Ground = base.dark ? f.pal.day : f.pal.night;
    const probeOf = (c: number) => makeBand({ ya: 0, yb: 0, x0: M, x1: M + Math.round(full * c), pad, s, sigma });
    const optsOf = (c: number) => ({ ...stackBase(Math.round(full * c)), ground: bandGround, limit: { display: 96, large: 82, medium: 70 }, headLines: 8, bodyLines: 9, floor: 36 });
    // The copy column widens (and the picture narrows) when a long word needs the room, the room kept for the numeral shrinks with it.
    const [colFrac, plan] = firstFit([0, 1, 2, 3, 4], k => {
      const c = [0.56, 0.64, 0.72, 0.8, 0.9][k], probe = probeOf(c), keep = [150, 150, 110, 60, 0][k];
      return [c, planStack(f, { ...optsOf(c), top: 0, bottom: f.geo.by(1186) - Math.max(probe.bot(0), probe.bot(W)) + Math.min(probe.top(0), probe.top(W)) - (f.top + keep) })] as const;
    });
    const colW = Math.round(full * colFrac), opts = optsOf(colFrac);
    const textW = Math.min(colW, widthOf(plan));
    const band0 = makeBand({ ya: 0, yb: 0, x0: M, x1: M + textW, pad, s, sigma });
    const yb = f.geo.by(1186) - Math.max(band0.bot(0), band0.bot(W));
    const ya = yb - plan.total;
    const band = makeBand({ ya, yb, x0: M, x1: M + textW, pad, s, sigma });
    // the slanted picture: parallel to the band edges, leaning at its left side, flush with the right edge of the slide
    const px = Math.min(Math.max(M + textW + 56, W - 360), W - 190), lean = 38, inset = 26;
    const pic: Pt[] = [[px + lean, band.top(px + lean) + inset], [W, band.top(W) + inset], [W, band.bot(W) - inset], [px - lean, band.bot(px - lean) - inset]];
    const y0 = Math.max(pic[0][1], pic[1][1]) + 22, y1 = Math.min(pic[2][1], pic[3][1]) - 22;
    const box = { x: px + lean + 14, y: y0, width: Math.max(160, W - M - px - lean - 14), height: Math.max(160, y1 - y0) };
    const holePoly = polyShape(pic);
    if (f.photo) f.path('bg-surface', surfaceWithHole(W, H, holePoly.shape, holePoly.x, holePoly.y), 0, 0, { fill: base.bg, evenodd: true }); else f.rect('base', 0, 0, W, H, base.bg);
    bandPath(band, false, bandGround.bg, f.photo ? { poly: holePoly } : undefined);
    stripe(band.top, -1, 10, 12, f.pal.signal);
    stripe(band.bot, 1, 10, 12, f.pal.signal);
    if (!f.photo) {
      if (f.product) f.productCard(box, 28);
      else { f.path('deco-window', holePoly.shape, holePoly.x, holePoly.y, { fill: f.pal.signal, fill2: mix(f.pal.signal, f.pal.deep, 0.7), angle: 135 }); artFill(f, box, holePoly.shape); }
    }
    texture(f, undefined, base); panorama(f);
    header(f, { ink: base.ink });
    // the poster numeral above the band, as large as the room left of the slope allows
    const glyph = f.numeral ?? String(f.index + 1).padStart(2, '0');
    const family = f.lining(f.dna.type.numeralStyle === 'serif-italic' ? (f.accentFamily ?? f.headFamily) : f.headFamily);
    const style = f.dna.type.numeralStyle, numTop = f.top + 8;
    let size = 360;
    const fits = (z: number) => { const w = f.measure(family, 700, z, -z * 0.03)(glyph); return w < full * 0.7 && numTop + capHeight(z) <= band.top(M + w) - 28; };
    while (size > 110 && !fits(size)) size -= 10;
    if (size >= 110) f.text('deco-numeral', glyph, M, numTop + capHeight(size), { size, weight: 700, fill: style === 'ghost' ? f.pal.signal : base.accent, family, ls: -size * 0.03, qa: 'decor', hollow: style === 'outline', strokeWidth: 5, opacity: style === 'ghost' ? 0.55 : 1 });
    f.g = bandGround;
    const stack = stackBlock(f, { ...opts, top: ya, bottom: yb }, plan);
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 25, ground: bandGround, maxWidth: textW });
    f.g = base;
    signature(f, { x: W - M - 150, y: f.top + 10, width: 150, height: 120 });
    footer(f);
  }
}
