import { cardFootprint, drawCard } from './captions';
import type { Ctx } from './draw-util';
import { safeRect } from './frame';
import { drawOverlay } from './overlays';
import type { HitTarget, MontageProject, Rect } from './types';
import type { Card } from './types';

const visibleCardsCache = new WeakMap<MontageProject, Card[]>();

/** Split caption cards around removed source ranges; word IDs and source timestamps remain untouched. */
export function visibleCards(p: MontageProject): Card[] {
  const cached = visibleCardsCache.get(p);
  if (cached) return cached;
  const cuts = p.cuts ?? [];
  const omitted = new Set(p.captionOmittedWordIds ?? []);
  if (!cuts.length && !omitted.size) {
    const visible = p.cards.filter(card => !card.hidden);
    visibleCardsCache.set(p, visible);
    return visible;
  }
  const result = p.cards.flatMap(card => {
    if (card.hidden) return [];
    const retained = p.words.slice(card.from, card.to + 1).map((word, offset) => ({ word, index: card.from + offset }))
      .filter(({ word }) => !omitted.has(word.id) && !cuts.some(cut => word.start < cut.end && word.end > cut.start));
    const groups: Array<typeof retained> = [];
    for (const entry of retained) {
      const last = groups.at(-1);
      if (last && last.at(-1)!.index + 1 === entry.index) last.push(entry);
      else groups.push([entry]);
    }
    return groups.map(group => {
      const first = group[0], last = group.at(-1)!;
      return {
        ...card,
        from: first.index,
        to: last.index,
        start: first.index === card.from ? card.start : first.word.start,
        end: last.index === card.to ? card.end : last.word.end,
      };
    });
  });
  visibleCardsCache.set(p, result);
  return result;
}

/**
 * The single frame painter used by live preview, hit-testing and export.
 * The caller draws the video frame first; this paints captions and overlays on top.
 */
export function drawMontage(ctx: Ctx, W: number, H: number, t: number, p: MontageProject): HitTarget[] {
  const hits: HitTarget[] = [];
  // Text lives inside the safe area of the chosen frame (Reels/Stories UI covers the top and bottom bands).
  const safe = p.frame ? safeRect(p.frame.format, W, H) : undefined;
  for (const o of p.overlays) {
    if (t < o.start || t >= o.end) continue;
    if (!safe) { hits.push({ type: 'overlay', id: o.id, rect: drawOverlay(ctx, W, H, o, t, p.style) }); continue; }
    // Overlay layouts are fractions of the frame height: lay them out in the safe band and shift it into place.
    ctx.save();
    ctx.translate(0, safe.y);
    const rect = drawOverlay(ctx, W, safe.h, o, t, p.style, { top: safe.y, bottom: H - safe.y - safe.h });
    ctx.restore();
    hits.push({ type: 'overlay', id: o.id, rect: o.kind === 'scene' ? { x: 0, y: 0, w: W, h: H } : { ...rect, y: rect.y + safe.y } });
  }
  const suppressed = p.captionOff.some(r => t >= r.start && t < r.end);
  const card = suppressed ? undefined : visibleCards(p).find(c => t >= c.start && t < c.end);
  if (card && !coveredByAnim(ctx, W, H, t, p, card, safe)) hits.push({ type: 'card', id: card.id, rect: drawCard(ctx, W, H, p.words, card, t, p.style, safe) });
  return hits;
}

/**
 * Owner rule (Claude montage): captions and Claude's animations never overlap. While an animation that paints where the
 * card would sit is on screen (or a full-screen one), the card is not drawn.
 */
export function coveredByAnim(ctx: Ctx, W: number, H: number, t: number, p: MontageProject, card: Card, safe?: Rect): boolean {
  const live = (p.anims ?? []).filter(a => t >= a.start && t < a.end && (a.fullscreen || a.box));
  if (!live.length) return false;
  if (live.some(a => a.fullscreen)) return true;
  const c = cardFootprint(ctx, W, H, p.words, card, p.style, safe), gap = W * 0.012;
  return live.some(({ box }) => box!.x * W < c.x + c.w + gap && (box!.x + box!.w) * W > c.x - gap && box!.y * H < c.y + c.h + gap && (box!.y + box!.h) * H > c.y - gap);
}
