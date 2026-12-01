import { cta, footer, ghostNumeral, header, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { artFill, fitNumeral, planStack, signatureBelow, stackBlock, surfaceWithWindow } from '../parts';
import { rectShape } from '../shapes';

/**
 * Two fields of different ground meet on a straight seam: the picture (or the signal art) takes one field edge to edge,
 * the copy sits on the other. The seam turns from slide to slide: vertical, horizontal, mirrored.
 */
export function splitField(f: Frame) {
  const M = f.M, g = f.g, flip = f.dna.composition.mirror;
  const ctaH = f.cta ? 78 : 0;
  const rad = Math.min(f.dna.shape.radius, 40);
  const numeral = () => f.numeral ?? String(f.index + 1).padStart(2, '0');

  // Vertical split: the picture on one side (full height above the footer), the copy on the other.
  const vertical = (pictureRight: boolean, ratio: number, limit: { display: number; large: number; medium: number }) => {
    // The picture field narrows when a long word needs the room for the copy.
    const colFits = (r: number) => { const w = Math.round(W * r); const tw0 = pictureRight ? W - w - M - 40 : W - w - 40 - M; try { planStack(f, { x: 0, top: f.top + 20, wrap: tw0, bottom: f.bottom, limit, headLines: 8, bodyLines: 10, gap: 36, ctaHeight: ctaH, ctaGap: 44, bodyFrom: 30, bodyTo: 25, floor: 34 }); return true; } catch { return false; } };
    const winW = Math.round(W * ([ratio, ratio * 0.8, ratio * 0.64, ratio * 0.5].find(colFits) ?? ratio * 0.5)), bottom = f.windowBottom;
    const px = pictureRight ? W - winW : 0;
    const shape = rectShape(winW, bottom, pictureRight ? rad : 0, 0, 0, pictureRight ? rad : 0);
    surfaceWithWindow(f, shape, px, 0, { ground: g, art: box => {
      const fs = fitNumeral(f, numeral(), f.lining(f.headFamily), Math.min(box.width * 0.8, 520), box.width * 0.86);
      f.text('deco-art-numeral', numeral(), box.x + box.width / 2, box.y + box.height * 0.5 + fs * 0.36, { size: fs, weight: 700, fill: f.pal.onSignal, family: f.lining(f.headFamily), anchor: 'middle', ls: -fs * 0.04, qa: 'decor', hollow: f.dna.type.numeralStyle === 'outline', strokeWidth: 4, opacity: f.dna.type.numeralStyle === 'ghost' ? 0.4 : 1 });
      motif(f, motifZone(f, { x: box.x, y: box.y, width: box.width, height: 520 }, 380), { color: f.pal.onSignal, color2: f.pal.onSignal, opacity: 0.22 });
    } });
    texture(f, undefined, g); panorama(f);
    const tx = pictureRight ? M : winW + 40, tw = pictureRight ? W - winW - M - 40 : W - winW - 40 - M;
    header(f, { x: tx, width: tw });
    const colOptions = { x: tx, top: f.top + 20, wrap: tw, bottom: f.bottom, limit, headLines: 8, bodyLines: 10, gap: 36, ctaHeight: ctaH, ctaGap: 44, bodyFrom: 30, bodyTo: 25, floor: 34 };
    const plan = planStack(f, colOptions);
    // Stories: the free height is shared above and below the copy instead of piling up under it.
    const lift = f.geo.stories ? Math.round(Math.max(0, f.bottom - colOptions.top - plan.total - 180) * 0.4) : 0;
    const stack = stackBlock(f, { ...colOptions, top: colOptions.top + lift }, plan);
    f.rect('deco-bar', tx, stack.head.firstBaseline - stack.head.fit.size * 0.8 - 36, 90, 10, g.deco);
    if (ctaH) cta(f, tx, stack.ctaTop, { height: ctaH, size: 25, maxWidth: tw });
    signatureBelow(f, tx, (ctaH ? stack.ctaTop + ctaH : stack.end) + 30, { width: Math.min(tw, 220) });
    footer(f, { x: pictureRight ? M : winW + 40 });
  };

  if (f.variant === 'hero') { vertical(!flip, 0.4, { display: 130, large: 104, medium: 80 }); return; }
  if (f.variant === 'bodyB') { vertical(flip, 0.34, { display: 108, large: 88, medium: 70 }); return; }

  if (f.variant === 'bodyA') {
    // Horizontal split: the picture is the top field; a numeral tab sits on the seam.
    const winTop = f.top - 4, split = f.geo.my(winTop - f.geo.dt - f.ribbon + 508);
    const shape = rectShape(W, split - winTop, rad, rad, 0, 0);
    surfaceWithWindow(f, shape, 0, winTop, { ground: g, art: box => {
      motif(f, motifZone(f, box, 560), { color: f.pal.onSignal, color2: f.pal.onSignal, opacity: 0.25 });
      f.text('deco-art-numeral', numeral(), box.x + box.width - M, box.y + box.height - 24, { size: 400, weight: 700, fill: f.pal.onSignal, family: f.lining(f.headFamily), anchor: 'end', ls: -16, qa: 'decor', hollow: f.dna.type.numeralStyle === 'outline', strokeWidth: 4, opacity: 0.9 });
    } });
    texture(f, undefined, g); panorama(f);
    const tabW = 150, tabX = flip ? W - M - tabW : M;
    f.rect('deco-tab', tabX, split - 6, tabW, 62, f.pal.signal);
    f.rect('deco-tab-line', tabX, split + 56, tabW, 4, f.pal.deep);
    header(f);
    const stack = stackBlock(f, { x: M, top: split + 100, wrap: W - 2 * M, bottom: f.bottom, limit: { display: 120, large: 98, medium: 76 }, headLines: 4, bodyLines: 4, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyWrap: 820, bodyFrom: 30, bodyTo: 25 });
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 6, size: 25 });
    signatureBelow(f, W - M - 220, stack.end - 40, { height: 150 });
    ghostNumeral(f, { x: W - M, y: f.geo.by(1130), size: 300 });
    footer(f);
    return;
  }

  // closing: the signal field carries the headline, the picture is the lower field.
  const field = f.pal.field, fieldH = Math.round(f.geo.pick(640, 590, f.geo.my(640)));
  if (f.photo) f.path('bg-surface', { d: `M0 0H${W}V${f.H}H0ZM0 ${fieldH + 40}H${W}V${f.windowBottom}H0Z`, width: W, height: f.H }, 0, 0, { fill: g.bg, evenodd: true });
  else f.rect('base', 0, 0, W, f.H, g.bg);
  if (f.product) f.productCard({ x: M, y: fieldH + 70, width: W - 2 * M, height: f.windowBottom - fieldH - 100 }, 36);
  else if (!f.photo) { const shape = rectShape(W, f.windowBottom - fieldH - 40, 0); f.path('deco-window', shape, 0, fieldH + 40, { fill: f.pal.signal, fill2: f.pal.deep, angle: 135 }); artFill(f, { x: 0, y: fieldH + 40, width: W, height: f.windowBottom - fieldH - 40 }, shape); }
  f.rect('deco-field', 0, 0, W, fieldH, field.bg, { qa: 'container' });
  texture(f, { x: 0, y: 0, width: W, height: fieldH }, field);
  panorama(f);
  header(f, { ink: field.ink, x: M });
  const stack = stackBlock(f, { x: M, top: f.top + 30, wrap: W - 2 * M, bottom: fieldH - 40, ground: field, limit: { display: 150, large: 116, medium: 86 }, headLines: 4, bodyLines: 4, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyWrap: 820, bodyFrom: 30, bodyTo: 25 });
  if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH - 6, size: 25, ground: field, fill: field.ink, ink: field.bg });
  footer(f);
}
