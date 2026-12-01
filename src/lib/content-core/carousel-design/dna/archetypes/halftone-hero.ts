import { cta, footer, header, panorama, signature, texture } from '../chrome';
import type { Ground } from '../colors';
import { Frame, W } from '../frame';
import { planStack, stackBlock } from '../parts';
import { ellipseShape, surfaceWithHole } from '../shapes';
import { dotField } from './shared';

type Rect = { x: number; y: number; width: number; height: number };
const clamp = (v: number) => Math.max(0, Math.min(1, v));

/**
 * A halftone cover: the picture dissolves into a screen of dots that grow until they join the solid plate carrying the headline.
 * Without a photo a giant halftone sphere (dots sized by their shading) stands where the picture would be; a product card sits in
 * front of it. The cover has the picture above the plate, the inside slides the plate on top or a column of picture beside it, the
 * closing a round plate of picture haloed by dots.
 */
export function halftoneHero(f: Frame) {
  const M = f.M, flip = f.dna.composition.mirror, full = W - 2 * M, v = f.variant, H = f.H;
  const base: Ground = f.g, field: Ground = f.pal.field;
  const ctaH = f.cta ? 78 : 0;
  const cell = v === 'hero' ? 26 : 24;
  const ink = base.deco;

  const stackOpts = (wrap: number, limit: { display: number; large: number; medium: number }, x = M) => ({ x, wrap, ground: field, limit, headLines: 5, bodyLines: 5, gap: 26, ctaHeight: ctaH, ctaGap: 30, bodyWrap: Math.min(wrap, 780), bodyFrom: 32, bodyTo: 26, stacked: false, floor: 34 });
  const firstFit = <T,>(tries: readonly number[], fit: (t: number) => T): T => { for (let i = 0; i < tries.length - 1; i++) { try { return fit(tries[i]); } catch { /* less room for the picture */ } } return fit(tries[tries.length - 1]); };

  /** A giant halftone sphere in `box`: dots large where the light falls, small in the shade. */
  const sphere = (box: Rect, cx: number, cy: number, r: number) => {
    const lx = cx - r * 0.35, ly = cy - r * 0.4;
    dotField(f, 'deco-ht-sphere', { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r }, ink, {
      cell, inside: (x, y) => Math.hypot(x - cx, y - cy) <= r && x >= box.x && x <= box.x + box.width && y >= box.y && y <= box.y + box.height,
      level: (x, y) => clamp(1.05 - Math.hypot(x - lx, y - ly) / (r * 1.45)) ** 0.9 + 0.05,
    });
  };

  /** What fills the picture region: the photo shows through a hole, else a sphere (and a card for a product). */
  const picture = (region: Rect, o: { circle?: boolean } = {}) => {
    const cx = region.x + region.width / 2 + (flip ? -1 : 1) * region.width * 0.08, cy = region.y + region.height / 2;
    const r = Math.min(region.width * 0.46, region.height * 0.52);
    if (f.photo) {
      const hole = o.circle ? ellipseShape(Math.min(region.width, region.height) / 2, Math.min(region.width, region.height) / 2) : { d: `M0 0H${region.width}V${region.height}H0Z`, width: region.width, height: region.height };
      const hx = o.circle ? region.x + region.width / 2 - hole.width / 2 : region.x, hy = o.circle ? region.y + region.height / 2 - hole.height / 2 : region.y;
      f.path('bg-surface', surfaceWithHole(W, H, hole, hx, hy), 0, 0, { fill: base.bg, evenodd: true });
      return;
    }
    f.rect('base', 0, 0, W, H, base.bg);
    if (o.circle && !f.product) {
      const rr = Math.min(region.width, region.height) / 2, shape = ellipseShape(rr, rr);
      f.path('deco-window', shape, region.x + region.width / 2 - rr, region.y + region.height / 2 - rr, { fill: f.pal.signal, fill2: f.pal.deep, angle: 135 });
      sphere(region, region.x + region.width / 2 + rr * 0.1, region.y + region.height / 2 + rr * 0.1, rr * 0.8);
      return;
    }
    sphere(region, cx, cy, r);
    if (f.product) {
      const cw = Math.min(region.width - 28, Math.max(Math.min(region.width * 0.62, region.height * 0.82), 300)), ch = Math.min(region.height - 40, cw * 1.12);
      f.productCard({ x: region.x + region.width / 2 - cw / 2, y: region.y + region.height / 2 - ch / 2, width: cw, height: ch }, 24);
    }
  };

  /** The dissolve: dots in the plate's colour, growing toward the plate (`toward(x, y)` = 0 far away, 1 at the plate). */
  const dissolve = (region: Rect, toward: (x: number, y: number) => number) => {
    if (!f.photo) return;
    dotField(f, 'deco-ht-dissolve', region, field.bg, { cell, level: (x, y) => clamp(toward(x, y)) * 1.12 });
  };

  // ---- cover: picture above, the plate below ------------------------------------------------------------------------------------
  if (v === 'hero') {
    const picTop = f.top - 6, limit = { display: 128, large: 106, medium: 86 };
    const opts = stackOpts(full, limit);
    const plan = firstFit([400, 320, 240, 160], keep => planStack(f, { ...opts, top: picTop + keep + 56, bottom: f.bottom }));
    const textTop = f.bottom - plan.total, plateTop = textTop - 48;
    const region = { x: 0, y: picTop, width: W, height: plateTop - picTop };
    picture(region);
    dissolve(region, (_x, y) => (y - (plateTop - region.height * 0.62)) / (region.height * 0.62));
    f.rect('deco-plate', 0, plateTop, W, H - plateTop, field.bg);
    f.rect('deco-plate-rule', 0, plateTop, W, 8, field.ink);
    texture(f, undefined, base); panorama(f);
    header(f, { ink: base.ink });
    signature(f, { x: flip ? M : W - M - 150, y: picTop + 18, width: 150, height: 150 });
    const stack = stackBlock(f, { ...opts, top: textTop, bottom: f.bottom }, plan);
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, ground: field, maxWidth: full });
    f.g = field;
    footer(f);
    return;
  }

  // ---- bodyA: the plate on top, the picture below it ----------------------------------------------------------------------------
  if (v === 'bodyA') {
    const limit = { display: 112, large: 94, medium: 78 }, opts = stackOpts(full, limit);
    const top = f.top + 8;
    const bottomPic = f.windowBottom;
    const plan = firstFit([420, 330, 240, 160], keep => planStack(f, { ...opts, top, bottom: bottomPic - keep - 40 }));
    const plateBottom = top + plan.total + 40;
    const region = { x: 0, y: plateBottom, width: W, height: bottomPic - plateBottom };
    picture(region);
    dissolve(region, (_x, y) => 1 - (y - plateBottom) / (region.height * 0.55));
    f.rect('deco-plate', 0, 0, W, plateBottom, field.bg);
    f.rect('deco-plate-rule', 0, plateBottom - 8, W, 8, field.ink);
    texture(f, undefined, base); panorama(f);
    header(f, { ink: field.ink });
    signature(f, { x: flip ? W - M - 150 : M, y: bottomPic - 170, width: 150, height: 150 });
    const stack = stackBlock(f, { ...opts, top, bottom: plateBottom - 20 }, plan);
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, ground: field, maxWidth: full });
    footer(f);
    return;
  }

  // ---- bodyB: a column of picture beside the plate ------------------------------------------------------------------------------
  if (v === 'bodyB') {
    const limit = { display: 100, large: 84, medium: 70 };
    const [edge, plan] = firstFit(f.product ? [0.42, 0.34, 0.26] : [0.42, 0.34, 0.26, 0.18], frac => {
      const e = Math.round(W * frac), tw = W - e - M - 40;
      return [e, planStack(f, { ...stackOpts(tw, limit, 0), headLines: 10, bodyLines: 12, top: f.top + 24, bottom: f.bottom })] as const;
    });
    const px = flip ? W - edge : 0, plateX = flip ? 0 : edge, tw = W - edge - M - 40, tx = flip ? M : edge + 40;
    const region = { x: px, y: 0, width: edge, height: f.windowBottom };
    picture(region);
    dissolve(region, (x) => (flip ? (region.x + region.width * 0.6 - x) / (region.width * 0.6) : (x - (region.x + region.width * 0.4)) / (region.width * 0.6)));
    f.rect('deco-plate', plateX, 0, W - edge, f.windowBottom, field.bg);
    f.rect('deco-plate-rule', flip ? W - edge - 8 : edge, 0, 8, f.windowBottom, field.ink);
    texture(f, undefined, base); panorama(f);
    header(f, { ink: field.ink, x: tx, width: tw });
    const opts = { ...stackOpts(tw, limit, tx), headLines: 10, bodyLines: 12 };
    const stack = stackBlock(f, { ...opts, top: f.top + 24, bottom: f.bottom }, plan);
    if (ctaH) cta(f, tx, stack.ctaTop, { height: ctaH - 4, size: 25, ground: field, maxWidth: tw });
    signature(f, { x: flip ? W - edge + 20 : 20, y: f.windowBottom - 170, width: Math.min(150, edge - 40), height: 150 });
    footer(f);
    return;
  }

  // ---- closing: a round plate of picture haloed by dots, the solid plate below -------------------------------------------------------
  const limit = { display: 120, large: 100, medium: 82 }, opts = stackOpts(full, limit);
  const picTop = f.top - 6;
  const plan = firstFit([420, 340, 260, 180], keep => planStack(f, { ...opts, top: picTop + keep + 56, bottom: f.bottom }));
  const textTop = f.bottom - plan.total, plateTop = textTop - 48;
  const areaH = plateTop - picTop, halo = Math.min(120, areaH * 0.2);
  const d = Math.max(200, Math.min(areaH - 2 * halo * 0.4, 520, W - 2 * M - 2 * halo * 0.6));
  const ccx = W / 2 + (flip ? -1 : 1) * Math.min(120, (W - d) / 2 - M), ccy = picTop + areaH / 2;
  const region = { x: ccx - d / 2, y: ccy - d / 2, width: d, height: d };
  picture(region, { circle: true });
  dotField(f, 'deco-ht-halo', { x: 0, y: picTop, width: W, height: areaH }, ink, {
    cell, inside: (x, y) => y < plateTop - 10 && Math.hypot(x - ccx, y - ccy) > d / 2 + 10,
    level: (x, y) => clamp(1 - (Math.hypot(x - ccx, y - ccy) - d / 2) / (halo + areaH * 0.22)) ** 1.3,
  });
  f.rect('deco-plate', 0, plateTop, W, H - plateTop, field.bg);
  f.rect('deco-plate-rule', 0, plateTop, W, 8, field.ink);
  texture(f, undefined, base); panorama(f);
  header(f, { ink: base.ink });
  signature(f, { x: flip ? W - M - 130 : M, y: picTop + 10, width: 130, height: 130 });
  const stack = stackBlock(f, { ...opts, top: textTop, bottom: f.bottom }, plan);
  if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, ground: field, maxWidth: full });
  f.g = field;
  footer(f);
}
