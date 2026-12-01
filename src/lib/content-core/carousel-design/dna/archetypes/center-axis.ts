import { cta, footer, header, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { artFill, fullBleed, planStack, signatureBelow, stackBlock, surfaceWithWindow, windowShape } from '../parts';
import { ellipseShape, rectShape } from '../shapes';

/**
 * Formal and symmetric: everything stands on one vertical axis inside a hairline frame. The picture is a full-bleed plate under a
 * veil (hero), an oval window (inside), a stadium strip (quote page) or a monogram (closing); ornaments mark the joints.
 */
export function centerAxis(f: Frame) {
  const M = f.M, g = f.g;
  const ctaH = f.cta ? 76 : 0;
  const full = W - 2 * M, midX = W / 2;
  const frameInk = f.photo && f.variant === 'hero' ? '#FFFFFF' : g.accent;
  const frame = () => {
    const i = Math.max(22, M - 44);
    f.path('deco-frame', rectShape(W - 2 * i, f.H - 2 * i, 0), i, i, { stroke: frameInk, strokeWidth: 2, opacity: 0.55, qa: 'decor' });
    f.path('deco-frame-2', rectShape(W - 2 * i - 18, f.H - 2 * i - 18, 0), i + 9, i + 9, { stroke: frameInk, strokeWidth: 1, opacity: 0.35, qa: 'decor' });
  };
  const diamond = (y: number, ink = g.accent) => {
    f.rect('deco-orn-l', midX - 120, y, 90, 2, ink, { opacity: 0.7 });
    f.rect('deco-orn-r', midX + 30, y, 90, 2, ink, { opacity: 0.7 });
    f.rect('deco-orn', midX - 8, y - 7, 16, 16, g.deco, { rotate: { deg: 45, cx: midX, cy: y + 1 } });
  };
  const limits = { display: 124, large: 100, medium: 80 };
  const stackAt = (top: number, bottom: number, ground = g, extra: { headLines?: number } = {}) => stackBlock(f, { x: M, top, wrap: full, bottom, align: 'middle', ground, limit: limits, headLines: extra.headLines ?? 4, bodyLines: 5, gap: 30, ctaHeight: ctaH, ctaGap: 34, bodyWrap: Math.min(full, 780), bodyFrom: 32, bodyTo: 26, stacked: false });
  const ctaMid = (top: number, ground = g) => { if (ctaH) cta(f, midX, top, { height: ctaH - 4, size: 26, maxWidth: 400, ground, center: midX === W / 2 }); };

  if (f.variant === 'hero' && f.photo) {
    const probe = planStack(f, { x: M, top: 0, wrap: full, bottom: 640, align: 'middle', limit: limits, headLines: 4, bodyLines: 5, gap: 30, ctaHeight: ctaH, ctaGap: 34, bodyWrap: Math.min(full, 780), bodyFrom: 32, bodyTo: 26, stacked: false });
    const top = Math.max(f.geo.my(560), f.geo.by(1130) - probe.total);
    fullBleed(f, { top: true, strength: 0.94, scrimFrom: top - 420 });
    frame(); texture(f, undefined, g); panorama(f);
    f.g = f.pal.night;
    header(f, { align: 'middle', x: M, width: full, ink: '#FFFFFF' });
    diamond(top - 50, '#FFFFFF');
    const stack = stackBlock(f, { x: M, top, wrap: full, bottom: f.bottom, align: 'middle', ground: f.pal.night, limit: limits, headLines: 4, bodyLines: 5, gap: 30, ctaHeight: ctaH, ctaGap: 34, bodyWrap: Math.min(full, 780), bodyFrom: 32, bodyTo: 26, stacked: false });
    ctaMid(stack.ctaTop, f.pal.night);
    footer(f, { ink: '#FFFFFF' });
    return;
  }

  if (f.variant === 'hero' || f.variant === 'bodyA') {
    const hero = f.variant === 'hero';
    const probe = planStack(f, { x: M, top: 0, wrap: full, bottom: 640, align: 'middle', limit: limits, headLines: 4, bodyLines: 5, gap: 30, ctaHeight: ctaH, ctaGap: 34, bodyWrap: Math.min(full, 780), bodyFrom: 32, bodyTo: 26, stacked: false });
    const top0 = f.top + 8, textTop = Math.max(f.geo.my(640), Math.min(f.geo.my(820), f.bottom - probe.total));
    const winH = Math.max(300, Math.min(f.geo.sy(hero ? 600 : 520), textTop - 70 - top0)), winW = Math.min(full - 120, winH * (hero ? 0.82 : 0.9));
    const shape = ellipseShape(winW / 2, winH / 2);
    surfaceWithWindow(f, shape, midX - winW / 2, top0, { ground: g });
    frame(); texture(f, undefined, g); panorama(f);
    header(f, { align: 'middle', x: M, width: full });
    diamond(top0 + winH + 34);
    const stack = stackAt(top0 + winH + 70, f.bottom);
    ctaMid(stack.ctaTop);
    signatureBelow(f, W - M - 160, f.geo.by(1010), { width: 150, height: 150 });
    footer(f);
    return;
  }

  if (f.variant === 'bodyB') {
    // quote page: the words on the axis, a stadium strip of picture below
    const pillH = Math.round(f.geo.sy(250)), pillY = f.geo.by(1150) - pillH;
    surfaceWithWindow(f, windowShape(f, 'pill', full, pillH), M, pillY, { ground: g });
    frame(); texture(f, undefined, g); panorama(f);
    header(f, { align: 'middle', x: M, width: full });
    f.text('deco-quote', '“', midX, f.top + 150, { size: 200, weight: 700, fill: f.pal.signal, family: f.accentFamily ?? f.headFamily, anchor: 'middle', qa: 'decor', opacity: 0.9 });
    const stack = stackAt(f.top + 190, pillY - 40 - ctaH, g, { headLines: 6 });
    ctaMid(Math.min(stack.ctaTop, pillY - 64));
    footer(f);
    void signature; void motif; void motifZone; void artFill;
    return;
  }

  // closing: monogram medallion on the axis
  const d = Math.round(f.geo.sy(330)), top0 = f.top + 10;
  f.rect('base', 0, 0, W, f.H, g.bg);
  f.circle('deco-medal', midX, top0 + d / 2, d / 2, f.pal.signal, { qa: 'decor' });
  f.path('deco-medal-ring', ellipseShape(d / 2 - 16, d / 2 - 16), midX - d / 2 + 16, top0 + 16, { stroke: f.pal.onSignal, strokeWidth: 2, dash: [3, 7], cap: 'round', qa: 'decor' });
  f.text('deco-medal-i', (f.input.brandName.trim()[0] ?? 'A').toUpperCase(), midX, top0 + d / 2 + d * 0.2, { size: d * 0.6, weight: 700, fill: f.pal.onSignal, family: f.accentFamily ?? f.headFamily, anchor: 'middle', qa: 'decor' });
  frame(); texture(f, undefined, g); panorama(f);
  header(f, { align: 'middle', x: M, width: full });
  diamond(top0 + d + 40);
  const stack = stackAt(top0 + d + 76, f.bottom);
  ctaMid(stack.ctaTop);
  footer(f);
}
