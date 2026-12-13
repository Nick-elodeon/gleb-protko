import { clamp01, easeOut, easeOutBack, roundRect, type Ctx } from './draw-util';
import { shiftIntoBounds } from './frame';
import type { CaptionLook, Card, MontageStyle, Rect, Word } from './types';

type PlacedWord = { index: number; text: string; x: number; w: number };
type Line = { words: PlacedWord[]; width: number };
export type CardLayout = { lines: Line[]; fontPx: number; lineH: number; width: number; height: number };

const fontString = (look: CaptionLook, family: string, px: number) => `${look.weight} ${px}px ${family}`;

/** Lay out one card: wraps by measured width, shrinking the font until it fits maxLines. */
/** Punctuation marks around a caption word (the owner's Claude montage rule: captions without punctuation). Copied from SA. */
export const stripPunctuation = (text: string) => text.replace(/[.,](?!\d)|(?<!\d)[.,]/gu, '').replace(/[!?;:«»"“”„()…]+/gu, '').replace(/^[—–-]+|[—–-]+$/gu, '').trim();
export const stripPunct = stripPunctuation;

export function layoutCard(ctx: Ctx, W: number, words: Word[], card: Card, look: CaptionLook, family: string, noPunct = false): CardLayout {
  const maxWidth = W * look.maxWidthPct / 100;
  let px = W * look.sizePct / 100;
  const texts = words.slice(card.from, card.to + 1).map(w => { const t = noPunct ? stripPunctuation(w.text) || w.text : w.text; return look.upper ? t.toUpperCase() : t; });
  for (let attempt = 0; attempt < 6; attempt++) {
    ctx.font = fontString(look, family, px);
    const space = ctx.measureText(' ').width;
    const lines: Line[] = [];
    let cur: PlacedWord[] = [], curW = 0;
    texts.forEach((t, i) => {
      const w = ctx.measureText(t).width;
      if (cur.length && curW + space + w > maxWidth) { lines.push({ words: cur, width: curW }); cur = []; curW = 0; }
      cur.push({ index: card.from + i, text: t, x: curW ? curW + space : 0, w });
      curW = curW ? curW + space + w : w;
      // a line break the person typed in the card text
      if (words[card.from + i]?.br && i < texts.length - 1) { lines.push({ words: cur, width: curW }); cur = []; curW = 0; }
    });
    if (cur.length) lines.push({ words: cur, width: curW });
    if (lines.length <= look.maxLines || attempt === 5) {
      const lineH = px * look.lineHeight;
      return { lines, fontPx: px, lineH, width: Math.max(...lines.map(l => l.width)), height: lines.length * lineH };
    }
    px *= 0.9;
  }
  throw new Error('unreachable');
}

function placeCard(ctx: Ctx, W: number, H: number, words: Word[], card: Card, style: MontageStyle, safe?: Rect) {
  const look = style.looks[card.look ?? style.defaultLook] ?? style.looks[style.defaultLook];
  const layout = layoutCard(ctx, W, words, card, look, style.fontFamily, style.noPunctuation);
  let cx = (look.x + (card.offset?.x ?? 0)) * W;
  let cy = (look.y + (card.offset?.y ?? 0)) * H;
  const pad = look.chip ? W * look.chip.padPct / 100 : 0;
  if (safe) {
    // Keep the whole block (and its chip padding) inside the safe area of the chosen frame.
    const x0 = look.align === 'center' ? cx - layout.width / 2 : cx;
    const shift = shiftIntoBounds({ x: x0 - pad, y: cy - layout.height / 2 - pad * 0.6, w: layout.width + pad * 2, h: layout.height + pad * 1.2 }, safe);
    cx += shift.dx; cy += shift.dy;
  }
  const left = look.align === 'center' ? cx - layout.width / 2 : cx;
  const top = cy - layout.height / 2;
  const rect: Rect = { x: left, y: top, w: layout.width, h: layout.height };
  // everything the card paints: chip, shadow and the pop/slide motion around the text
  const grow = Math.max(pad, layout.fontPx * 0.25);
  const footprint: Rect = { x: rect.x - grow, y: rect.y - grow - layout.lineH * 0.6, w: rect.w + grow * 2, h: rect.h + grow * 2 + layout.lineH * 0.6 };
  return { look, layout, cx, cy, left, top, rect, footprint };
}

/** Where a card would paint (text, chip, shadow, entrance motion), without drawing it. */
export function cardFootprint(ctx: Ctx, W: number, H: number, words: Word[], card: Card, style: MontageStyle, safe?: Rect): Rect {
  return placeCard(ctx, W, H, words, card, style, safe).footprint;
}

/** Draws one card at time t and returns its bounding box (for hit-testing and dragging). */
/** «По слову»: projects saved before 'single' existed carry the word look as 'static'. */
export const isSingleWordLook = (look: { id: string; wordMode: string }) => look.wordMode === 'single' || look.id === 'word';

/** The part of a card to paint at time t: for a one-word look only the word being spoken (the last one started). */
export function cardAt(words: Word[], card: Card, t: number, style: MontageStyle): Card {
  const look = style.looks[card.look ?? style.defaultLook] ?? style.looks[style.defaultLook];
  if (!look || !isSingleWordLook(look) || card.to <= card.from) return card;
  let i = card.from;
  for (let k = card.from; k <= card.to; k++) if (t >= words[k].start - 0.02) i = k;
  const start = i === card.from ? card.start : Math.max(card.start, words[i].start - 0.02);
  const end = i === card.to ? card.end : Math.min(card.end, words[i + 1].start - 0.02);
  return { ...card, from: i, to: i, start, end };
}

export function drawCard(ctx: Ctx, W: number, H: number, words: Word[], whole: Card, t: number, style: MontageStyle, safe?: Rect): Rect {
  const card = cardAt(words, whole, t, style);
  const { look, layout, cx, cy, left, top, rect } = placeCard(ctx, W, H, words, card, style, safe);

  const age = t - card.start, left_ = card.end - t;
  let alpha = 1, scale = 1, dy = 0;
  if (look.enter === 'fade') alpha = clamp01(age / 0.12);
  if (look.enter === 'pop') { scale = 0.82 + 0.18 * easeOutBack(age / 0.18); alpha = clamp01(age / 0.08); }
  if (look.enter === 'slide-up') { dy = (1 - easeOut(age / 0.2)) * layout.lineH * 0.6; alpha = clamp01(age / 0.14); }
  if (look.exit === 'fade') alpha *= clamp01(left_ / 0.1);

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy + dy); ctx.scale(scale, scale); ctx.translate(-cx, -cy);
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';

  if (look.chip) {
    const pad = W * look.chip.padPct / 100;
    ctx.fillStyle = look.chip.color;
    roundRect(ctx, rect.x - pad, rect.y - pad * 0.6, rect.w + pad * 2, rect.h + pad * 1.2, W * look.chip.radiusPct / 100);
    ctx.fill();
  }
  if (look.shadow) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = layout.fontPx * 0.18; ctx.shadowOffsetY = layout.fontPx * 0.04; }

  ctx.font = fontString(look, style.fontFamily, layout.fontPx);
  layout.lines.forEach((line, li) => {
    const lineLeft = look.align === 'center' ? cx - line.width / 2 : left;
    const y = top + li * layout.lineH + layout.lineH / 2;
    for (const pw of line.words) {
      const word = words[pw.index];
      const spoken = t >= word.start - 0.02;
      const active = t >= word.start - 0.02 && t < word.end + 0.04;
      const revealMode = look.wordMode.startsWith('reveal');
      if (revealMode && !spoken) continue;
      const wAge = t - word.start;
      let wa = 1, ws = 1, wdy = 0;
      if (look.wordMode === 'reveal-fade') wa = clamp01(wAge / 0.1);
      if (look.wordMode === 'reveal-pop') { ws = 0.7 + 0.3 * easeOutBack(wAge / 0.16); wa = clamp01(wAge / 0.06); }
      if (look.wordMode === 'reveal-slide') { wdy = (1 - easeOut(wAge / 0.16)) * layout.lineH * 0.3; wa = clamp01(wAge / 0.1); }
      if (look.wordMode === 'karaoke' && active) ws = 1.06;
      const colour = (look.wordMode === 'karaoke' && active) || word.emphasis ? look.accent : look.color;
      const wx = lineLeft + pw.x, wcx = wx + pw.w / 2;
      ctx.save();
      ctx.globalAlpha *= wa;
      ctx.translate(wcx, y + wdy); ctx.scale(ws, ws);
      ctx.textAlign = 'center';
      if (look.strokeColor && look.strokePct) { ctx.strokeStyle = look.strokeColor; ctx.lineWidth = layout.fontPx * look.strokePct / 100; ctx.strokeText(pw.text, 0, 0); }
      ctx.fillStyle = colour;
      ctx.fillText(pw.text, 0, 0);
      ctx.restore();
    }
  });
  ctx.restore();
  return rect;
}
