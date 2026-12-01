import { cta, footer, ghostNumeral, grade, header, motif, motifZone, panorama, signature, texture } from '../chrome';
import { Frame, W } from '../frame';
import { cardSurface, planStack, signatureBelow, stackBlock, surfaceWithWindow, windowShape } from '../parts';
import type { Ground } from '../colors';

/**
 * A sheet of paper floating over the picture: the copy sits on an opaque card (shadow in the DNA's style) that rises from the
 * bottom, hangs from the top, or overlaps a strip of picture from the side. Everything the card holds is set on the card's own ground.
 */
export function cardFloat(f: Frame) {
  const M = f.M, flip = f.dna.composition.mirror;
  const bg = f.g;
  const card: Ground = bg.dark ? f.pal.day : f.pal.night;
  const ctaH = f.cta ? 76 : 0;
  const inset = Math.max(20, M - 52), pad = M - inset;
  const rx = Math.max(24, Math.min(f.dna.shape.radius, 56));
  const cardW = W - 2 * inset, innerX = inset + pad, innerW = cardW - 2 * pad;
  const full = (ground: Ground) => { if (f.photo) { grade(f); } else { f.rect('base', 0, 0, W, f.H, ground.bg); } };
  const limits = { display: 118, large: 98, medium: 78 };
  const onCard = () => { f.g = card; };
  /** Where a card that hangs from the top starts: under the app bar on a Stories canvas. */
  const cardY = f.geo.stories ? f.geo.ty(inset) + 24 : inset;

  const plan = (top: number, bottom: number, wrap: number) => planStack(f, { x: innerX, top, wrap, bottom, ground: card, limit: limits, headLines: 5, bodyLines: 6, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyFrom: 32, bodyTo: 26, stacked: false });

  if (f.variant === 'hero' || f.variant === 'closing') {
    const closing = f.variant === 'closing';
    const probe = plan(0, 700, innerW);
    const headerRoom = 96;
    const cardTop = Math.max(f.geo.my(f.product ? 640 : 330), f.bottom - headerRoom - probe.total);
    full(bg);
    if (f.product) f.productCard({ x: M, y: f.top, width: W - 2 * M, height: Math.max(300, cardTop - f.top + 30) }, 40);
    else if (!f.photo) {
      motif(f, motifZone(f, { x: 0, y: 0, width: W, height: cardTop }, 620), { ground: bg, opacity: 0.9 });
      // The big initial takes the side the signature (starburst, stamp) does not: they used to overlap and the stamp clipped the letter.
      f.text('deco-ghost-initial', (f.input.brandName.trim()[0] ?? 'A').toUpperCase(), flip ? W - M : M, cardTop - 20, { size: 420, weight: 700, fill: bg.deco, family: f.accentFamily ?? f.headFamily, anchor: flip ? 'end' : 'start', opacity: 0.3, qa: 'decor' });
    }
    texture(f, undefined, bg); panorama(f);
    cardSurface(f, { x: inset, y: cardTop, width: cardW, height: f.H - inset - cardTop }, card, rx);
    onCard();
    header(f, { x: innerX, y: cardTop + 58, width: innerW });
    const stack = stackBlock(f, { x: innerX, top: cardTop + headerRoom, wrap: innerW, bottom: f.bottom, ground: card, limit: limits, headLines: 5, bodyLines: 6, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyFrom: 32, bodyTo: 26, stacked: false });
    if (ctaH) cta(f, innerX, stack.ctaTop, { height: ctaH - 4, size: 26, ground: card, maxWidth: innerW });
    signature(f, { x: flip ? inset + 12 : W - inset - 170, y: cardTop - 78, width: 150, height: 150 }, { ground: card });
    footer(f, { x: innerX, ink: card.ink });
    void closing;
    return;
  }

  if (f.variant === 'bodyA') {
    // the card hangs from the top and is as tall as its copy; a wide window of picture fills the rest
    const probe = planStack(f, { x: innerX, top: 0, wrap: innerW, bottom: 640, ground: card, limit: { display: 110, large: 90, medium: 72 }, headLines: 5, bodyLines: 5, gap: 26, ctaHeight: ctaH, ctaGap: 26, bodyFrom: 30, bodyTo: 25, stacked: false });
    const cardH = Math.min(f.geo.sy(760), 112 + probe.total + 44);
    const winTop = cardY + cardH + 34, winH = f.windowBottom - winTop;
    full(bg);
    surfaceWithWindow(f, windowShape(f, 'rect', cardW, winH), inset, winTop, { ground: bg });
    texture(f, undefined, bg); panorama(f);
    cardSurface(f, { x: inset, y: cardY, width: cardW, height: cardH }, card, rx);
    onCard();
    header(f, { x: innerX, y: cardY + 58, width: innerW });
    const stack = stackBlock(f, { x: innerX, top: cardY + 112, wrap: innerW, bottom: cardY + cardH - 30, ground: card, limit: { display: 110, large: 90, medium: 72 }, headLines: 5, bodyLines: 5, gap: 26, ctaHeight: ctaH, ctaGap: 26, bodyFrom: 30, bodyTo: 25, stacked: false });
    if (ctaH) cta(f, innerX, stack.ctaTop, { height: ctaH - 6, size: 25, ground: card, maxWidth: innerW });
    f.g = bg;
    footer(f);
    signatureBelow(f, W - M - 170, winTop - 90, { width: 150, height: 150 });
    return;
  }

  // bodyB: a strip of picture on one side, the card overlapping it
  const iwOf = (sw: number) => { const ov = Math.max(0, Math.min(40, pad - 20)); const cx0 = flip ? inset : sw - ov; return W - cx0 - (flip ? sw - ov : inset) - 2 * pad; };
  const cardTop = f.geo.stories ? cardY : 150;
  const stripFits = (sw: number) => { try { planStack(f, { x: 0, top: cardTop + 112, wrap: iwOf(sw), bottom: f.geo.by(1150), ground: card, limit: { display: 100, large: 84, medium: 68 }, headLines: 7, bodyLines: 9, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyFrom: 30, bodyTo: 25, stacked: false }); return true; } catch { return false; } };
  const stripW = [330, 250, 180].find(stripFits) ?? 180, overlap = Math.max(0, Math.min(40, pad - 20)), cardX = flip ? inset : stripW - overlap, cw = W - cardX - (flip ? stripW - overlap : inset);
  const sx = flip ? W - stripW : 0;
  full(bg);
  surfaceWithWindow(f, windowShape(f, 'rect', stripW, f.windowBottom), sx, 0, { ground: bg });
  texture(f, undefined, bg); panorama(f);
  cardSurface(f, { x: cardX, y: cardTop, width: cw, height: f.windowBottom - cardTop - 20 }, card, rx);
  onCard();
  const ix = cardX + pad, iw = cw - 2 * pad;
  header(f, { x: ix, y: cardTop + 58, width: iw });
  const stack = stackBlock(f, { x: ix, top: cardTop + 112, wrap: iw, bottom: f.geo.by(1150), ground: card, limit: { display: 100, large: 84, medium: 68 }, headLines: 7, bodyLines: 9, gap: 28, ctaHeight: ctaH, ctaGap: 30, bodyFrom: 30, bodyTo: 25, stacked: false });
  if (ctaH) cta(f, ix, stack.ctaTop, { height: ctaH - 6, size: 25, ground: card, maxWidth: iw });
  f.g = bg;
  footer(f);
  void plan;
}
