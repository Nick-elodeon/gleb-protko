import { capHeight } from '../../common';
import { cta, footer, header, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { planStack, signatureBelow, stackBlock, surfaceWithWindow, windowShape } from '../parts';

/**
 * A numeral (the number in the headline, else the slide's place in the series, else the brand initial) set at poster size beside
 * a picture window. The row of numeral and window leads, the copy sits beneath on the full measure.
 */
export function giantNumeral(f: Frame) {
  const M = f.M, g = f.g, flip = f.dna.composition.mirror, full = W - 2 * M;
  const ctaH = f.cta ? 76 : 0;
  const initial = (f.input.brandName.trim()[0] ?? 'A').toUpperCase();
  const glyph = f.variant === 'closing' ? initial : f.numeral ?? String(f.index + 1).padStart(2, '0');
  const style = f.dna.type.numeralStyle;
  const family = f.lining(style === 'serif-italic' ? (f.accentFamily ?? f.headFamily) : f.headFamily);
  const ls = (size: number) => -size * 0.03;
  const widthOf = (size: number) => f.measure(family, 700, size, ls(size))(glyph);

  // Largest numeral whose cap height is at most `maxH` and width at most `maxW`.
  const sizeFor = (maxH: number, maxW: number) => {
    let size = Math.min(600, Math.floor(maxH / 0.72));
    while (size > 120 && (widthOf(size) > maxW || capHeight(size) > maxH)) size -= 6;
    return size;
  };

  const limits = { display: 104, large: 88, medium: 72 };
  const probe = planStack(f, { x: M, top: 0, wrap: full, bottom: 760, limit: limits, headLines: 4, bodyLines: 4, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyWrap: Math.min(full, 800), bodyFrom: 32, bodyTo: 26, stacked: false });
  const rowTop = f.top + 8, gapBlocks = 28, gapRow = 54;
  const free = f.bottom - rowTop - probe.total - gapRow - gapBlocks;
  // The numeral takes as much as the width allows, but at most 62% of the free height; the strip of picture takes the rest.
  const maxNum = Math.max(160, Math.min(f.geo.sy(f.variant === 'hero' ? 520 : 400), free * 0.7));
  const size = sizeFor(maxNum, full);
  const numW = widthOf(size), numH = capHeight(size);
  const stripH = Math.max(150, Math.min(f.geo.sy(300), free - numH));
  const stripFirst = f.variant === 'bodyA';
  const numRight = f.variant === 'bodyB' ? !flip : f.variant === 'bodyA' ? flip : flip;
  const numTop = stripFirst ? rowTop + stripH + gapBlocks : rowTop;
  const stripTop = stripFirst ? rowTop : rowTop + numH + gapBlocks;
  surfaceWithWindow(f, windowShape(f, 'rect', full, stripH), M, stripTop, { ground: g });
  texture(f, undefined, g); panorama(f);
  header(f);
  f.text('deco-numeral', glyph, numRight ? W - M : M, numTop + numH, {
    size, weight: 700, fill: style === 'ghost' ? f.pal.signal : f.g.accent, family, ls: ls(size), anchor: numRight ? 'end' : 'start', qa: 'decor',
    hollow: style === 'outline', strokeWidth: 5, opacity: style === 'ghost' ? 0.55 : 1,
  });
  if (f.dna.motif.kind !== 'none') motif(f, motifZone(f, { x: numRight ? M : M + numW + 20, y: numTop, width: Math.max(160, full - numW - 20), height: numH }, Math.min(numH, 260)), { opacity: 0.35 });
  const top = rowTop + numH + gapBlocks + stripH + gapRow;
  const stack = stackBlock(f, { x: M, top, wrap: full, bottom: f.bottom, limit: limits, headLines: 4, bodyLines: 4, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyWrap: Math.min(full, 800), bodyFrom: 32, bodyTo: 26, stacked: false });
  if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 4, size: 26 });
  signatureBelow(f, W - M - 210, Math.min(stack.end + 24, (ctaH ? stack.ctaTop : stack.end) - 20), { width: 190, height: 150 });
  footer(f);
  void signature;
}
