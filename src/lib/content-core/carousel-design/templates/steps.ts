import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf } from '../geometry';
import { accentOver, addBody, canvasProp, addCta, addHeadline, addKicker, addMeta, addPriceTag, addProductCard, fitStack, LayoutBuilder, makeContext, stackAt, stackHeight, type Ctx, type DesignInput, type Fitted } from '../common';
import { WHITE } from '../theme';


function rail(b: LayoutBuilder, ctx: Ctx) {
  const { index, total } = ctx.input;
  const railY = geoOf(ctx.input.format).ty(96);
  const photo = ctx.kind === 'P';
  b.rect('deco-track', 84, railY, 912, 8, photo ? WHITE : ctx.theme.TX, { rx: 4, opacity: photo ? 0.4 : 0.14 });
  b.rect('deco-progress', 84, railY, Math.round(912 * (index + 1) / total), 8, ctx.theme.AC, { rx: 4 });
}

/** A round badge carrying the step number, or a check mark on the last slide. */
function badge(b: LayoutBuilder, ctx: Ctx, cx: number, cy: number, r: number, mode: 'number' | 'check') {
  const { AC, OA } = ctx.theme;
  b.circle('deco-badge', cx, cy, r, AC);
  if (mode === 'number') {
    const label = String(ctx.input.index);
    const size = Math.round(r * (label.length > 1 ? 0.84 : 1.04));
    b.text('deco-number', label, cx, cy + Math.round(size * 0.36), { size, weight: 700, fill: OA, family: ctx.head, anchor: 'middle', ls: 0 });
    return;
  }
  const k = r / 86;
  const vx = cx - 10 * k, vy = cy + 22 * k;
  const arm = (id: string, length: number, dx: number, dy: number, deg: number) => {
    const mx = vx + dx / 2, my = vy + dy / 2, w = length + 12 * k;
    b.rect(id, mx - w / 2, my - 6 * k, w, 12 * k, OA, { rx: 6 * k, rotate: { deg, cx: mx, cy: my } });
  };
  arm('deco-check-a', 30 * k, -22 * k, -22 * k, 45);
  arm('deco-check-b', 64 * k, 45 * k, -45 * k, -45);
}

export function buildSteps(input: DesignInput): SlideLayout {
  const G = geoOf(input.format), BOTTOM = G.by(1150), SLIDE_HEIGHT = G.height;
  const tail = canvasProp(input);
  const ctx = makeContext(input, { head: 'Montserrat, sans-serif', body: 'Montserrat, sans-serif' }, false);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const closing = position === 'closing';
  const ctaHeight = ctx.cta ? 76 : 0;
  const options = { bodyGap: 28, ctaHeight, ctaGap: 40 };
  const text = (headFrom: number, headTo: number, headMax: number, bodyFrom: number, bodyMax: number, wrap: number, accept: (head: Fitted, body: Fitted | undefined) => boolean) => fitStack(ctx.fonts,
    { text: input.headline, family: ctx.head, weight: 700, from: headFrom, to: headTo, step: 4, lh: kind === 'S' && position === 'cover' ? 1.02 : 1.08, ls: -1, wrap: 912, maxLines: headMax },
    { text: input.body, family: ctx.body, weight: 400, from: bodyFrom, to: 28, step: 2, lh: 1.4, ls: 0, wrap, maxLines: bodyMax }, accept);

  if (kind === 'P') {
    const hOff = position === 'cover' ? 112 : 132;
    const fit = text(position === 'cover' ? 108 : 88, position === 'cover' ? 56 : 48, 3, 38, 5, 880, (head, body) => BOTTOM - hOff - stackHeight(head, body, options) >= G.my(420));
    const pt = Math.max(G.my(420), Math.min(G.my(780), BOTTOM - hOff - stackHeight(fit.head, fit.body, options)));
    rail(b, ctx);
    b.rect('bg-panel', 0, pt, SLIDE_WIDTH, SLIDE_HEIGHT - pt, t.BG);
    b.rect('deco-edge', 0, pt, SLIDE_WIDTH, 8, t.AC);
    addPriceTag(b, ctx, pt - 24 - 112, position === 'cover' ? undefined : { x: 276, width: 720 });
    if (position !== 'cover') badge(b, ctx, 150, pt, 100, closing ? 'check' : 'number');
    addKicker(b, ctx, position === 'cover' ? 84 : 282, position === 'cover' ? pt + 66 : pt + 66, { size: 24, ls: 4, fill: t.ACI, wrap: 640 });
    const stack = stackAt(pt + hOff, fit.head, fit.body, options);
    addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap: 912, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: 3 });
    if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: 880, maxLines: 5 });
    if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, 84, stack.ctaTop, { height: 76, size: 30, ls: 1.5, fill: t.AC, label: t.OA });
    addMeta(b, ctx, t.TX);
    return { version: 1, ...tail, background: { zoom: 1.5, focusX: 0.5, focusY: 0.8 }, elements: b.elements };
  }

  b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
  rail(b, ctx);

  if (kind === 'C') {
    const hasBadge = position !== 'cover';
    const rowH = hasBadge ? 2 * 62 + 28 : 0;
    const gapAfter = hasBadge ? 40 : 0;
    const headOffset = hasBadge ? rowH + gapAfter + 28 : 96;
    const fit = text(72, 44, 2, 34, 3, 880, (head, body) => BOTTOM - (G.ty(128) + G.pick(440, 250, G.sy(440)) + headOffset) - stackHeight(head, body, options) >= 0);
    const stackH = stackHeight(fit.head, fit.body, options);
    const cardBottom = Math.min(G.my(820), BOTTOM - headOffset - stackH), cardY = G.ty(128);
    b.orb('orb-1', 960, 150, 340, t.AC, 0.32);
    b.rect('deco-card-shadow', 84, cardY + 14, 912, cardBottom - cardY, t.TX, { rx: 36, opacity: 0.12 });
    addProductCard(b, ctx, { x: 84, y: cardY, width: 912, height: cardBottom - cardY, rx: 36 });
    if (hasBadge) {
      badge(b, ctx, 84 + 62, cardBottom + 28 + 62, 62, closing ? 'check' : 'number');
      addKicker(b, ctx, 84 + 62 * 2 + 28, cardBottom + 28 + 62 + 8, { size: 26, ls: 4, fill: t.ACI, wrap: 640 });
    } else {
      addKicker(b, ctx, 84, cardBottom + 64, { size: 26, ls: 4, fill: t.ACI, wrap: 912 });
    }
    const stack = stackAt(cardBottom + headOffset, fit.head, fit.body, options);
    addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap: 912, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: 2 });
    if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: 880, maxLines: 3 });
    if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, 84, stack.ctaTop, { height: 76, size: 30, ls: 1.5, fill: t.AC, label: t.OA });
    addMeta(b, ctx, t.TX);
    return { version: 1, ...tail, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
  }

  // S: cover, middle (the big step number) and closing (summary with a check).
  b.orb('orb-1', 950, 160, 420, t.AC, t.tone === 'light' ? 0.22 : 0.4, 14);
  if (position === 'cover') {
    const stairs = (G.format === '1:1' ? [100, 170, 240, 310] : [150, 270, 390, 510].map(h => Math.round(G.sy(h)))).map(Math.round);
    const coverTop = G.pick(300, 232, G.ty(300));
    const fit = text(112, 64, 3, 38, 4, 560, (head, body) => stackAt(coverTop, head, body, options).bottom <= G.pick(700, 640, G.my(700)));
    addKicker(b, ctx, 84, G.pick(190, 150, G.ty(190)), { size: 26, ls: 4, fill: t.ACI, wrap: 912 });
    const stack = stackAt(coverTop, fit.head, fit.body, options);
    stairs.forEach((height, i) => b.rect(`deco-step-${i + 1}`, 84 + i * 228, G.by(1170) - height, 216, height, t.AC, { rx: 12, opacity: [0.28, 0.5, 0.75, 1][i] }));
    b.circle('deco-flag', 996 - 108, G.by(1170) - stairs[3] - 56, 36, t.SC);
    addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap: 912, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: 3 });
    if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: 560, maxLines: 4 });
    if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, 84, stack.ctaTop, { height: 76, size: 30, ls: 1.5, fill: t.AC, label: t.OA });
    addMeta(b, ctx, t.TX);
    return { version: 1, ...tail, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
  }

  addKicker(b, ctx, 84, G.ty(190), { size: 26, ls: 4, fill: t.ACI, wrap: 912 });
  let headTop: number;
  if (closing) {
    badge(b, ctx, 170, G.my(360), Math.round(G.sy(96)), 'check');
    b.rect('rule-m', 84, G.my(500), 912, 3, t.TX, { opacity: 0.15 });
    headTop = G.my(570);
  } else {
    const label = String(input.index);
    b.text('deco-number', label, 70, G.my(520), { size: Math.round(G.sy(label.length > 1 ? 250 : 300)), weight: 700, fill: t.AC, family: ctx.head, ls: -10 });
    b.rect('rule-m', 84, G.my(570), 912, 3, t.TX, { opacity: 0.15 });
    headTop = G.my(630);
  }
  const fit = text(92, 48, 3, 40, 5, 880, (head, body) => stackAt(headTop, head, body, options).bottom <= BOTTOM);
  const stack = stackAt(headTop, fit.head, fit.body, options);
  addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap: 912, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: 3 });
  if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: 880, maxLines: 5 });
  if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, 84, stack.ctaTop, { height: 76, size: 30, ls: 1.5, fill: t.AC, label: t.OA });
  addMeta(b, ctx, t.TX);
  return { version: 1, ...tail, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
}
