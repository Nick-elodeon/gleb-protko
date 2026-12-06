import { ellipsize } from '../../common';
import { cta, footer, ghostNumeral, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { emitBody, descent, headBlock, planStack, signatureBelow, stackBlock, surfaceWithWindow, windowShape } from '../parts';
import { capHeight } from '../../common';

/**
 * Magazine cover: a ruled masthead (the brand name set large), the headline as a feature title, then the picture in a wide plate
 * with the standfirst under it. Inside: two columns (picture left or right, copy beside), a pull-quote page, a colophon closing.
 */
function mastTitle(f: Frame, emit = true): number {
  const M = f.M, g = f.g, width = W - 2 * M;
  const name = f.input.brandName.toUpperCase();
  let size = f.cover ? 74 : 44;
  const m = (s: number) => f.measure(f.headFamily, 700, s, 6)(name);
  while (size > 26 && m(size) > width) size -= 2;
  const label = ellipsize(name, width, f.measure(f.headFamily, 700, size, 6));
  const t0 = f.geo.ty(0) + f.ribbon;
  if (emit) f.rect('deco-rule', M, M - 8 + t0, width, f.cover ? 8 : 4, g.ink);
  const base = M + 12 + t0 + capHeight(size);
  if (emit) f.text('brand-name', label, W / 2, base, { size, weight: 700, fill: g.ink, family: f.headFamily, ls: 6, anchor: 'middle', wrap: width, maxLines: 1, qa: 'text-label' });
  const lineY = base + descent(size) + 14;
  if (emit) f.rect('deco-rule-2', M, lineY, width, 2, g.ink, { opacity: 0.9 });
  const kicker = f.input.kicker?.trim();
  if (kicker && emit) f.text('deco-kicker', ellipsize(kicker.toUpperCase(), width * 0.7, f.measure(f.bodyFamily, 700, 24, 3)), M, lineY + 38, { size: 24, weight: 700, fill: g.accent, family: f.bodyFamily, ls: 3, wrap: width * 0.7, maxLines: 1, qa: 'text-meta' });
  if (emit) f.text('deco-issue', `№ ${String(f.index + 1).padStart(2, '0')}`, W - M, lineY + 38, { size: 24, weight: 700, fill: g.ink, family: f.bodyFamily, ls: 3, anchor: 'end', opacity: 0.7, qa: 'text-meta' });
  return lineY + 62;
}

export function masthead(f: Frame) {
  const M = f.M, g = f.g, flip = f.dna.composition.mirror, fullW = W - 2 * M;
  const ctaH = f.cta ? 76 : 0, hasBody = f.input.body.trim().length > 0;
  const radius = Math.min(f.dna.shape.radius, 28);

  if (f.variant === 'hero') {
    const top = mastTitle(f, false) + 30;
    // The button column is as wide as its label needs (a long label like «Получить консультацию» may not be cut short).
    const ctaW = ctaH ? Math.min(560, Math.max(340, Math.ceil(f.measure(f.headFamily, 700, 24, 2)(f.cta ?? '')) + 104)) : 0;
    const colW = ctaH ? fullW - ctaW - 20 : fullW;
    // The standfirst is fitted first: a long one takes the room from the plate, not from the type.
    const bodyFits = hasBody ? f.bodyFits(colW, 6, 30, 22) : [];
    const heightOf = (c: { size: number; lh: number; lines: string[] }) => capHeight(c.size) + (c.lines.length - 1) * c.lh + descent(c.size);
    const bodyFit = bodyFits.find(c => heightOf(c) <= 150) ?? bodyFits[bodyFits.length - 1];
    const winBottom = Math.min(f.geo.by(hasBody || ctaH ? 960 : 1120), bodyFit ? f.bottom - 34 - Math.max(heightOf(bodyFit), ctaH ? 0 : 0) : f.geo.by(1120));
    const head = measureHead(f, top, fullW, winBottom - f.geo.pick(330, 200, 330), { display: 168, large: 132, medium: 96 });
    const winTop = head.bottom + 36;
    surfaceWithWindow(f, windowShape(f, 'rect', fullW, winBottom - winTop), M, winTop, { ground: g });
    // Headline emitted after the surface so a photo hole never hides it.
    headBlock(f, { x: M, top, wrap: fullW, bottom: winTop - 24, limit: { display: 168, large: 132, medium: 96 }, maxLines: 4 });
    texture(f, undefined, g); panorama(f); mastTitle(f);
    if (bodyFit) emitBody(f, bodyFit, { x: M, top: winBottom + 34, wrap: colW, bottom: f.bottom, maxLines: 6 });
    if (ctaH) cta(f, W - M - ctaW, winBottom + 58, { height: ctaH, size: 26, maxWidth: ctaW });
    signature(f, { x: flip ? M + 10 : W - M - 170, y: winBottom - 110, width: 160, height: 160 });
    footer(f, { rule: true });
    return;
  }

  if (f.variant === 'bodyA') {
    const top = mastTitle(f, false) + 26, winH = f.geo.by(1130) - top - 10;
    // The picture column narrows when a long word needs the room.
    const fitsWith = (w: number) => { try { planStack(f, { x: 0, top, wrap: fullW - w - 44, bottom: f.bottom, limit: { display: 110, large: 92, medium: 72 }, headLines: 8, bodyLines: 12, gap: 34, ctaHeight: ctaH, bodyFrom: 32, bodyTo: 26, floor: 34 }); return true; } catch { return false; } };
    const winW = [Math.min(400, Math.round(fullW * 0.42)), 330, 270, 220].find(fitsWith) ?? 220;
    const wx = flip ? W - M - winW : M, tx = flip ? M : M + winW + 44, tw = fullW - winW - 44;
    surfaceWithWindow(f, windowShape(f, 'rect', winW, winH), wx, top, { ground: g, art: undefined });
    texture(f, undefined, g); panorama(f); mastTitle(f);
    const stack = stackBlock(f, { x: tx, top, wrap: tw, bottom: f.bottom, limit: { display: 110, large: 92, medium: 72 }, headLines: 8, bodyLines: 12, gap: 34, ctaHeight: ctaH, bodyFrom: 32, bodyTo: 26, floor: 34 });
    f.rect('deco-rule-3', tx, stack.head.firstBaseline - stack.head.fit.size * 0.9 - 22, 90, 6, g.deco);
    if (ctaH) cta(f, tx, stack.ctaTop, { height: ctaH, size: 26, maxWidth: tw });
    signatureBelow(f, tx, (ctaH ? stack.ctaTop + ctaH : stack.end) + 30);
    // The square has no free corner under the copy: the ghost numeral would cross the body and the signature.
    if (f.geo.format !== '1:1') ghostNumeral(f, { x: flip ? 420 : 960, y: f.geo.by(1110), size: 360 });
    footer(f, { rule: true });
    return;
  }

  if (f.variant === 'bodyB') {
    const top = mastTitle(f, false) + 20;
    const quoteOpts = { x: M, wrap: fullW, limit: { display: 130, large: 104, medium: 80 }, headLines: 5, bodyLines: 5, gap: 32, bodyWrap: Math.min(fullW, 780), bodyFrom: 32, bodyTo: 26, ctaHeight: ctaH, ctaGap: 26 };
    let winH = Math.round(f.geo.sy(330));
    // Stories: the picture grows up to the copy instead of leaving an empty band between them.
    if (f.geo.stories) {
      try { const plan = planStack(f, { ...quoteOpts, top: top + 90, bottom: f.geo.by(1130) - winH - 36 }); winH = Math.max(winH, f.geo.by(1130) - (top + 90 + plan.total) - 56); } catch { /* keep the plain plate */ }
    }
    const winTop = f.geo.by(1130) - winH;
    surfaceWithWindow(f, windowShape(f, 'rect', fullW, winH), M, winTop, { ground: g });
    texture(f, undefined, g); panorama(f); mastTitle(f);
    const quoteSize = 150;
    f.text('deco-quote', '“', M - 6, top + quoteSize * 0.72, { size: quoteSize, weight: 700, fill: f.pal.signal, family: f.accentFamily ?? f.headFamily, qa: 'decor', opacity: 0.9 });
    const stack = stackBlock(f, { x: M, top: top + 90, wrap: fullW, bottom: winTop - 36, limit: { display: 130, large: 104, medium: 80 }, headLines: 5, bodyLines: 5, gap: 32, bodyWrap: Math.min(fullW, 780), bodyFrom: 32, bodyTo: 26, ctaHeight: ctaH, ctaGap: 26 });
    if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH, size: 26 });
    footer(f, { rule: true });
    return;
  }

  // closing: colophon
  f.rect('base', 0, 0, W, f.H, g.bg);
  mastTitle(f);
  const top = mastTitle(f, false) + 40;
  const opts = { x: M, top, wrap: fullW, bottom: f.geo.by(1130), limit: { display: 150, large: 120, medium: 90 }, headLines: 5, bodyLines: 5, gap: 34, bodyWrap: Math.min(fullW, 780), ctaHeight: ctaH, ctaGap: 44 };
  const plan = planStack(f, opts);
  // The motif takes the free room under the copy, on the left half: the signature keeps the right, so they never meet.
  const freeTop = top + plan.total + 50, freeH = f.geo.by(1130) - freeTop;
  if (freeH >= 200) motif(f, motifZone(f, { x: M, y: freeTop, width: W / 2 - M, height: freeH }, Math.min(360, freeH)), { opacity: g.deco === g.ink ? 0.1 : 0.5 });
  texture(f, undefined, g); panorama(f);
  const stack = stackBlock(f, opts, plan);
  if (ctaH) cta(f, M, stack.ctaTop, { height: ctaH + 6, size: 28 });
  signatureBelow(f, W - M - 220, (ctaH ? stack.ctaTop + ctaH + 20 : stack.end + 30), { height: 150 });
  footer(f, { rule: true });
  void radius;
}

/** A trial fit of the headline to know how tall it is before the window below it is placed. */
function measureHead(f: Frame, top: number, wrap: number, bottom: number, limit: { display: number; large: number; medium: number }) {
  const from = limit[f.dna.type.headlineClass];
  const fits = f.headFits(wrap, 4, from, 48);
  const fit = fits.find(c => top + capHeight(c.size) + (c.lines.length - 1) * c.lh + descent(c.size) <= bottom);
  if (!fit) throw new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
  return { bottom: top + capHeight(fit.size) + (fit.lines.length - 1) * fit.lh + descent(fit.size) };
}
