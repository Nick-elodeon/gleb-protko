import { cta, footer, ghostNumeral, header, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { planStack, signatureBelow, stackBlock, surfaceWithWindow, windowShape } from '../parts';
import { archShape, ellipseShape } from '../shapes';

/**
 * Soft and tall: the picture sits in an arch (or a round window) with an outline echo behind it, the copy hangs below in a
 * gentle column. The arch moves: right, left, centred, small.
 */
export function archWindow(f: Frame) {
  const M = f.M, g = f.g, flip = f.dna.composition.mirror;
  const ctaH = f.cta ? 76 : 0;
  const base = Math.min(f.dna.shape.radius, 36);
  const archPlace = (x: number, y: number, w: number, h: number, round = false) => {
    const shape = round ? ellipseShape(w / 2, h / 2) : archShape(w, h, base);
    surfaceWithWindow(f, shape, x, y, { ground: g });
    // outline echo, offset toward the page edge
    const ex = x + (flip ? 26 : -26);
    f.path('deco-arch-echo', round ? ellipseShape(w / 2, h / 2) : archShape(w, h, base), ex, y + 20, { stroke: g.deco, strokeWidth: 3, opacity: 0.8 });
  };

  if (f.variant === 'hero' || f.variant === 'closing') {
    const closing = f.variant === 'closing';
    const textWrap = W - 2 * M, limit = closing ? { display: 130, large: 104, medium: 80 } : { display: 118, large: 98, medium: 78 };
    const probe = planStack(f, { x: M, top: 0, wrap: textWrap, bottom: 760, limit, headLines: 4, bodyLines: 4, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyFrom: 32, bodyTo: 26, stacked: false });
    const textH = probe.total;
    const archTop = f.top + 4, textTop = Math.min(f.bottom - textH, f.geo.my(760));
    const archH = Math.max(300, Math.min(f.geo.sy(720), textTop - 44 - archTop));
    const archW = closing ? 520 : 560;
    const ax = closing ? (W - archW) / 2 : flip ? M : W - M - archW;
    archPlace(ax, archTop, archW, archH);
    texture(f, undefined, g); panorama(f);
    motif(f, motifZone(f, { x: flip ? ax + archW + 30 : M, y: archTop + archH * 0.35, width: closing ? 150 : Math.max(120, (flip ? W - M - ax - archW : ax - M) - 40), height: 320 }, 220), { opacity: 0.9 });
    header(f);
    const stack = stackBlock(f, { x: M, top: textTop, wrap: textWrap, bottom: f.bottom, limit, headLines: 4, bodyLines: 4, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyFrom: 32, bodyTo: 26, stacked: false, align: closing ? 'middle' : 'start' });
    if (ctaH) cta(f, closing ? W / 2 : M, stack.ctaTop, { height: ctaH - 4, size: 26, maxWidth: 400, center: closing });
    signatureBelow(f, flip ? M : W - M - 200, archTop + archH - 80, { width: 150, height: 150 });
    footer(f);
    return;
  }

  if (f.variant === 'bodyA') {
    const colFits = (w: number) => { try { planStack(f, { x: 0, top: f.top + 46, wrap: W - 2 * M - w - 48, bottom: f.bottom, limit: { display: 100, large: 84, medium: 68 }, headLines: 8, bodyLines: 12, gap: 30, ctaHeight: ctaH, ctaGap: 34, bodyFrom: 30, bodyTo: 25, stacked: false, floor: 36 }); return true; } catch { return false; } };
    const archW = [Math.min(420, Math.round((W - 2 * M) * 0.44)), 340, 280, 230].find(colFits) ?? 230, archTop = f.top + 40, archH = f.geo.by(1130) - archTop;
    const ax = flip ? W - M - archW : M, tx = flip ? M : M + archW + 48, tw = W - 2 * M - archW - 48;
    archPlace(ax, archTop, archW, archH);
    texture(f, undefined, g); panorama(f);
    header(f, { x: tx, width: tw });
    const stack = stackBlock(f, { x: tx, top: f.top + 46, wrap: tw, bottom: f.bottom, limit: { display: 100, large: 84, medium: 68 }, headLines: 8, bodyLines: 12, gap: 30, ctaHeight: ctaH, ctaGap: 34, bodyFrom: 30, bodyTo: 25, stacked: false, floor: 36 });
    if (ctaH) cta(f, tx, stack.ctaTop, { height: ctaH - 6, size: 25, maxWidth: tw });
    ghostNumeral(f, { x: flip ? 480 : 980, y: f.geo.by(1120), size: 330 });
    signatureBelow(f, tx, (ctaH ? stack.ctaTop + ctaH : stack.end) + 28, { width: Math.min(tw, 200) });
    footer(f);
    return;
  }

  // bodyB: a small round window centred, the copy centred under it.
  const d = Math.round(f.geo.sy(360)), top = f.top + 20;
  const x = (W - d) / 2;
  surfaceWithWindow(f, windowShape(f, 'circle', d, d), x, top, { ground: g });
  f.path('deco-arch-echo', ellipseShape(d / 2 + 22, d / 2 + 22), x - 22, top - 22, { stroke: g.deco, strokeWidth: 3, opacity: 0.8 });
  texture(f, undefined, g); panorama(f);
  header(f, { align: 'middle', x: M, width: W - 2 * M });
  const stack = stackBlock(f, { x: M, top: top + d + 70, wrap: W - 2 * M, bottom: f.bottom, align: 'middle', limit: { display: 110, large: 90, medium: 72 }, headLines: 4, bodyLines: 5, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyWrap: 800, bodyFrom: 32, bodyTo: 26, stacked: false });
  if (ctaH) cta(f, W / 2, stack.ctaTop, { height: ctaH - 4, size: 26, maxWidth: 420, center: true });
  footer(f);
  void signature;
}
