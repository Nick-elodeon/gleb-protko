import { cta, footer, header, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { planStack, signatureBelow, stackBlock, surfaceWithWindow } from '../parts';
import { ellipseShape, rectShape, starShape, tiltedRect } from '../shapes';
import { bestTextOn } from '../../../carousel-theme';

/**
 * Cut-outs on a table: the picture is a tilted print with tape, stickers sit on its corners, the headline is big and friendly
 * with a marker under the key word. The tilt alternates slide to slide.
 */
export function stickerCollage(f: Frame) {
  const M = f.M, g = f.g, flip = f.dna.composition.mirror, full = W - 2 * M;
  const ctaH = f.cta ? 78 : 0;
  const tilt = (f.index % 2 === 0 ? -1 : 1) * (flip ? -1 : 1) * (f.variant === 'bodyB' ? 3 : 5);
  const radius = Math.max(14, Math.min(f.dna.shape.radius, 44));
  const numeral = String(f.index + 1).padStart(2, '0');
  const limits = f.variant === 'closing' ? { display: 128, large: 104, medium: 82 } : { display: 124, large: 100, medium: 80 };
  const stickerFill = f.pal.signal2, stickerInk = bestTextOn(stickerFill);

  const sticker = (cx: number, cy: number, r: number, text: string) => {
    const points = f.dna.shape.family === 'sharp' || f.dna.shape.family === 'technical' ? 10 : 14;
    const star = starShape(points, r, r * 0.8, -90, f.dna.shape.family === 'soft' || f.dna.shape.family === 'pill');
    f.path('deco-opt-sticker', star, cx - r, cy - r, { fill: stickerFill, rotate: { deg: tilt * -2, cx, cy }, qa: 'obstacle' });
    const size = Math.round(r * (text.length > 2 ? 0.62 : 0.9));
    f.text('deco-opt-sticker-t', text, cx, cy + size * 0.36, { size, weight: 700, fill: stickerInk, family: f.lining(f.headFamily), anchor: 'middle', rotate: { deg: tilt * -2, cx, cy }, qa: 'decor' });
  };

  const probe = planStack(f, { x: M, top: 0, wrap: full, bottom: 640, limit: limits, headLines: 4, bodyLines: 4, gap: 26, ctaHeight: ctaH, ctaGap: 28, bodyWrap: Math.min(full, 820), bodyFrom: 32, bodyTo: 26, stacked: false });
  const textTop = Math.max(f.geo.my(f.variant === 'closing' ? 700 : 600), f.bottom - probe.total);

  if (f.variant === 'closing') {
    // a big sticker with the initial, the copy under it
    f.rect('base', 0, 0, W, f.H, g.bg);
    const r = Math.max(130, Math.min(230, (textTop - f.top - 30) / 2));
    const cy = f.top + 20 + r;
    sticker(W / 2 + (flip ? -150 : 150) * 0.2, cy, r, (f.input.brandName.trim()[0] ?? 'A').toUpperCase());
    f.rect('deco-opt-tape', W / 2 - 90, cy - r - 8, 180, 44, f.pal.signal, { rotate: { deg: tilt, cx: W / 2, cy: cy - r + 14 }, opacity: 0.92, qa: 'obstacle' });
    texture(f, undefined, g); panorama(f);
    header(f);
    const stack = stackBlock(f, { x: M, top: textTop, wrap: full, bottom: f.bottom, limit: limits, headLines: 4, bodyLines: 4, gap: 26, ctaHeight: ctaH, ctaGap: 28, bodyWrap: Math.min(full, 820), bodyFrom: 32, bodyTo: 26, stacked: false });
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, maxWidth: full });
    footer(f);
    return;
  }

  const winTop = f.top + 18;
  const winW = f.variant === 'bodyA' ? full - 140 : full - 40;
  // The tilt widens the print's bounding box by about width x sin(tilt): the print is made that much shorter, so that its lowest corner keeps
  // clear of the headline (and of the marker behind its first word, which rises above the cap line).
  const lift = f.product ? 0 : Math.ceil(winW * Math.sin(Math.abs(tilt) * Math.PI / 180));
  const winH = Math.max(260, Math.min(f.geo.sy(f.variant === 'hero' ? 600 : 460), textTop - 64 - winTop - lift));
  const tilted = f.product ? rectShape(winW, winH, radius) : tiltedRect(winW, winH, radius, tilt);
  const wx = (W - tilted.width) / 2 + (f.variant === 'bodyA' ? (flip ? -50 : 50) : 0);
  surfaceWithWindow(f, tilted, wx, winTop, { ground: g, art: undefined });
  texture(f, undefined, g); panorama(f);
  header(f);
  // tape at the top edge of the print
  f.rect('deco-opt-tape', wx + tilted.width / 2 - 70, winTop - 14, 140, 40, f.pal.signal, { rotate: { deg: -tilt, cx: wx + tilted.width / 2, cy: winTop + 6 }, opacity: 0.92, qa: 'obstacle' });
  const r = f.variant === 'hero' ? 96 : 78;
  // On a product card the price sits at the bottom corner: the sticker takes the top corner instead.
  sticker(flip ? wx + r * 0.7 : wx + tilted.width - r * 0.7, f.product ? winTop + r * 0.45 : winTop + tilted.height - r + 8, r, numeral);
  if (f.dna.motif.kind !== 'none' && !f.photo) motif(f, motifZone(f, { x: 0, y: winTop, width: W, height: winH }, 200), { opacity: 0.0 });
  const stack = stackBlock(f, { x: M, top: textTop, wrap: full, bottom: f.bottom, limit: limits, headLines: 4, bodyLines: 4, gap: 26, ctaHeight: ctaH, ctaGap: 28, bodyWrap: Math.min(full, 820), bodyFrom: 32, bodyTo: 26, stacked: false });
  if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26, maxWidth: full });
  signatureBelow(f, W - M - 190, (ctaH ? stack.ctaTop : stack.end) + 4, { width: 170, height: 150 });
  footer(f);
  void signature; void ellipseShape;
}
