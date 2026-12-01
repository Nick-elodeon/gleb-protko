import { ellipsize } from '../common';
import { cta, footer, header, motif, texture } from './chrome';
import { Frame, W } from './frame';
import { stackBlock, surfaceWithWindow, windowShape } from './parts';

/**
 * The safe variant every archetype falls back to: an opaque surface, the photo (or product card) in a window above a plate of
 * copy, nothing overlapping. It still carries the DNA's type, colours, shape language and chrome.
 */
export function composeSafe(f: Frame) {
  const g = f.g, M = f.M, hasCta = Boolean(f.cta);
  const headWrap = W - 2 * M;
  const ctaHeight = hasCta ? 78 : 0;
  let lastError: unknown;
  for (const winH of f.photo || f.product ? [460, 360, 270, 190, 0].map((h, k) => k === 4 ? h : Math.round(f.geo.sy(h))) : [0]) {
    const mark = f.els.length;
    try {
      const winTop = f.top - 6;
      const textTop = winH ? winTop + winH + 40 : f.top + 10;
      if (winH) surfaceWithWindow(f, windowShape(f, 'rect', headWrap, winH), M, winTop, { ground: g });
      else { f.rect('base', 0, 0, W, f.H, g.bg); if (f.photo) { /* photo hidden under the plate */ } }
      if (!winH) f.rect('deco-bar', M, f.top - 6, 120, 12, f.pal.signal, { rx: 3 });
      texture(f, undefined, g);
      motif(f, { x: W - 260, y: -60, width: 300, height: 300 }, { opacity: 0.35 });
      header(f);
      const stack = stackBlock(f, { x: M, top: textTop + (winH ? 0 : 36), wrap: headWrap, bottom: f.bottom, limit: { display: 112, large: 92, medium: 76 }, floor: 44, headLines: 6, bodyLines: 6, ctaHeight, ctaGap: 36, stacked: false });
      if (hasCta) cta(f, M, stack.ctaTop, { height: ctaHeight, maxWidth: headWrap });
      footer(f);
      return;
    } catch (error) { lastError = error; f.els.length = mark; f.resetIds(); }
  }
  void ellipsize;
  throw lastError;
}
