import { cta, footer, ghostNumeral, header, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { bodyBlock, fitNumeral, headBlock, planStack, stackBlock, surfaceWithWindow } from '../parts';
import { rectShape } from '../shapes';

/**
 * Swiss/brutalist poster: a headline stacked huge (one short word per line) filling the page, one thick rule, the body as a small caption,
 * the photo as a block that bleeds off one edge. The seam: a strip, a band, a block: it moves from slide to slide.
 */
export function posterStack(f: Frame) {
  const M = f.M, g = f.g, flip = f.dna.composition.mirror;
  const X = (x: number, w: number) => flip ? W - x - w : x;
  const ctaH = f.cta ? 80 : 0;
  const tl = (radius: number) => flip ? [0, radius, radius, 0] as const : [radius, 0, 0, radius] as const;
  const rad = Math.min(f.dna.shape.radius, 36);

  if (f.variant === 'hero') {
    // Block at the bottom, bleeding off the side; headline above it.
    const blockW = Math.round(W * 0.44), blockTop = f.geo.my(f.photo || f.product || !f.input.body.trim() ? 800 : 880), blockBottom = f.windowBottom;
    const hasBlock = true;
    const corners = f.product ? [rad, rad, rad, rad] as const : tl(rad);
    const shape = rectShape(blockW, blockBottom - blockTop, corners[0], corners[1], corners[2], corners[3]);
    const bx = f.product ? X(W - M - blockW, blockW) : flip ? 0 : W - blockW;
    surfaceWithWindow(f, hasBlock ? shape : undefined, bx, blockTop, { ground: g });
    texture(f, undefined, g); panorama(f);
    header(f);
    const head = headBlock(f, { x: M, top: f.top, wrap: W - 2 * M, bottom: blockTop - 110, limit: { display: 230, large: 160, medium: 110 }, maxLines: 5, stacked: true, align: flip ? 'start' : 'start' });
    const barY = Math.min(blockTop - 44, head.bottom + 34);
    f.rect('deco-bar', M, barY, 200, 16, g.deco, { rx: f.dna.shape.radius ? 4 : 0 });
    const colW = (f.product ? W - blockW - 2 * M : W - blockW - M) - 36;
    const cx = flip ? W - M - colW : M;
    if (f.input.body.trim()) bodyBlock(f, { x: cx, top: Math.max(barY + 60, blockTop + 40), wrap: colW, bottom: f.bottom, maxLines: 9, from: 30, to: 26 });
    if (f.cta && f.cta) cta(f, cx, f.geo.by(1100) - ctaH + 40, { height: ctaH, size: 26, maxWidth: colW });
    signature(f, { x: flip ? W - M - 260 : M, y: blockTop + 20, width: 260, height: 260 });
    footer(f);
    return;
  }

  if (f.variant === 'bodyA') {
    // A vertical strip bleeding off the edge; the headline stack beside it.
    const colFits = (w: number) => { try { planStack(f, { x: 0, top: f.top + 24, wrap: W - w - M - 36, bottom: f.bottom, limit: { display: 130, large: 100, medium: 78 }, stacked: true, headLines: 6, bodyLines: 8, gap: 40, ctaHeight: ctaH }); return true; } catch { return false; } };
    const stripW = [270, 210, 150].find(colFits) ?? 150, bottom = f.windowBottom;
    const shape = rectShape(stripW, bottom, 0, 0, flip ? rad : 0, flip ? 0 : rad);
    const sx = flip ? 0 : W - stripW;
    surfaceWithWindow(f, shape, sx, 0, { ground: g, art: box => {
      const numeral = f.numeral ?? String(f.index + 1).padStart(2, '0');
      f.text('deco-art-numeral', numeral, box.x + box.width / 2, f.geo.my(640) + 110, { size: fitNumeral(f, numeral, f.lining(f.headFamily), 300, box.width - 28, -0.047), weight: 700, fill: f.pal.onSignal, family: f.lining(f.headFamily), anchor: 'middle', ls: -14, qa: 'decor', hollow: f.dna.type.numeralStyle === 'outline', strokeWidth: 4 });
    } });
    texture(f, undefined, g); panorama(f); ghostNumeral(f, { x: flip ? 700 : 760, y: f.geo.by(1100), size: 420 });
    header(f, { x: flip ? stripW + 36 : M, width: W - stripW - M - 36 - 20 });
    const tx = flip ? stripW + 36 : M, tw = W - stripW - M - 36;
    const stack = stackBlock(f, { x: tx, top: f.top + 24, wrap: tw - (flip ? 0 : 0), bottom: f.bottom, limit: { display: 130, large: 100, medium: 78 }, stacked: true, headLines: 6, bodyLines: 8, gap: 40, ctaHeight: ctaH });
    f.rect('deco-bar', tx, stack.head.firstBaseline - stack.head.fit.size * 0.72 - 40, 120, 12, g.deco);
    if (ctaH) cta(f, tx, stack.ctaTop, { height: ctaH, size: 26, maxWidth: tw });
    signature(f, { x: tx, y: f.geo.by(1000), width: 220, height: 160 });
    footer(f);
    return;
  }

  // bodyB and closing: a band across the top, the stack below it.
  const bandH = Math.round(f.geo.my(f.variant === 'closing' ? 300 : 430));
  const shape = rectShape(W, bandH, 0, 0, rad, rad);
  surfaceWithWindow(f, shape, 0, 0, { ground: g, art: box => {
    f.rect('deco-band-tint', box.x, box.y, box.width, box.height, f.pal.deep, { opacity: 0.22 });
    motif(f, motifZone(f, { x: Math.round(W * 0.42), y: 0, width: Math.round(W * 0.58), height: bandH }, 420), { color: f.pal.onSignal, color2: f.pal.onSignal, opacity: 0.22 });
    const numeral = f.numeral ?? String(f.index + 1).padStart(2, '0');
    f.text('deco-art-numeral', numeral, flip ? W - M : M, bandH - 40, { size: Math.min(380, Math.floor((bandH - 40 - (f.headerY + 50)) / 0.74)), weight: 700, fill: f.pal.onSignal, family: f.lining(f.headFamily), anchor: flip ? 'end' : 'start', ls: -16, qa: 'decor', hollow: f.dna.type.numeralStyle === 'outline', strokeWidth: 4 });
  } });
  if (f.photo) f.gradient('scrim-top', 0, 0, W, bandH, f.pal.night.bg, 0.92, 0, 'down');
  texture(f, undefined, g); panorama(f);
  header(f, { ink: f.photo ? '#FFFFFF' : f.product ? '#111111' : f.pal.onSignal, y: f.headerY, opacity: 1 });
  const top = bandH + 56;
  const stack = stackBlock(f, { x: M, top, wrap: W - 2 * M, bottom: f.bottom, limit: { display: 150, large: 112, medium: 84 }, stacked: true, headLines: 5, bodyLines: 5, gap: 38, bodyWrap: Math.min(W - 2 * M, 760), ctaHeight: ctaH });
  if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH, size: 28 });
  signature(f, { x: W - M - 200, y: f.geo.by(1010), width: 200, height: 150 });
  footer(f);
}
