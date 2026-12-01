import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf } from '../geometry';
import { contrastRatio } from '../../carousel-theme';
import { accentOver, canvasProp, addBody, addHeadline, addMeta, addPriceTag, ellipsize, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, stackAt, stackHeight, type Ctx, type DesignInput, type Fitted } from '../common';
import { INK, mix, WHITE } from '../theme';

/** The tilted sticker straddles the panel edge and sags about 60 px below it: the headline starts clear of that (layout QA keeps 16 px). */
const PHOTO_PAD = 96;
/** Space between the product card and the headline: the sticker under the card needs it. */
const CARD_GAP = 140;

/** A tilted sticker with the kicker on it. */
function sticker(b: LayoutBuilder, ctx: Ctx, cx: number, cy: number, fill: string, ink: string, maxText = 280) {
  const rotate = { deg: -6, cx, cy };
  const measure = measureOf(ctx.fonts, ctx.head, 700, 34, 2);
  const text = ellipsize(kickerText(ctx), maxText, measure);
  const width = Math.max(190, Math.round(measure(text)) + 56);
  b.rect('deco-sticker', cx - width / 2, cy - 48, width, 96, fill, { rx: 20, rotate });
  b.text('brand-name', text, cx, cy + 12, { size: 34, weight: 700, fill: ink, family: ctx.head, ls: 2, anchor: 'middle', wrap: 340, maxLines: 1, rotate });
}

/** Full-width block button with a hard offset shadow. */
function blockButton(b: LayoutBuilder, ctx: Ctx, top: number, height: number, fill: string, label: string, shadow: string) {
  b.rect('deco-shadow', 96, top + 12, 912, height, shadow);
  b.rect('cta-button', 84, top, 912, height, fill);
  b.text('cta-label', ctx.cta!, 540, top + Math.round(height * 0.66), { size: height > 96 ? 44 : 38, weight: 700, fill: label, family: ctx.head, ls: 2, anchor: 'middle', wrap: 880, maxLines: 1 });
}

export function buildPop(input: DesignInput): SlideLayout {
  const G = geoOf(input.format), BOTTOM = G.by(1150), SLIDE_HEIGHT = G.height;
  const ctx = makeContext(input, { head: 'Oswald, sans-serif', body: 'Open Sans, sans-serif' }, true);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const photo = kind === 'P', product = kind === 'C';
  const cover = position === 'cover';
  const headText = ctx.caps ? input.headline.toUpperCase() : input.headline;
  const btn = ctx.cta ? (product ? 88 : 96) : 0;
  const options = { bodyGap: 26, ctaHeight: btn, ctaGap: 40 };
  const onAccent = photo;
  const panel = t.ACD;
  const headFill = onAccent ? t.OA : t.TX;
  const bodyFill = onAccent ? t.OA : t.BD;
  const btnFill = onAccent ? t.OA : (contrastRatio(t.OA, t.AC) >= 4.5 ? t.AC : t.ACD);
  const btnLabel = onAccent ? (contrastRatio(panel, t.OA) >= 3 ? panel : t.TX) : t.OA;
  const shadow = onAccent ? mix(panel, '#000000', 0.35) : t.TX;
  const headSpec = photo ? { from: 96, to: 52, lines: 3 } : product ? { from: 84, to: 52, lines: 2 } : { from: cover ? 128 : 112, to: 64, lines: 3 };
  const bodySpec = photo || product ? { from: 30, to: 26, lines: 3 } : { from: 36, to: 28, lines: 3 };
  const wrap = 912;

  const topEnd = photo ? 0 : product ? G.pick(560, 380, G.my(560)) : G.pick(470, 300, G.my(470) + 170);
  const fit = fitStack(ctx.fonts,
    { text: headText, family: ctx.head, weight: 700, from: headSpec.from, to: headSpec.to, step: 4, lh: 1.06, ls: 0, wrap, maxLines: headSpec.lines },
    { text: input.body, family: ctx.body, weight: 400, from: bodySpec.from, to: bodySpec.to, step: 2, lh: 1.35, ls: 0, wrap: 880, maxLines: bodySpec.lines },
    (head: Fitted, body: Fitted | undefined) => {
      const h = stackHeight(head, body, options);
      return photo ? BOTTOM - h - PHOTO_PAD - 40 >= G.pick(640, 380, G.sy(640)) : product ? BOTTOM - h - CARD_GAP - G.ty(96) >= G.pick(480, 280, G.sy(480)) : topEnd + 36 + 70 + h <= BOTTOM + 20;
    });
  const h = stackHeight(fit.head, fit.body, options);

  if (photo) {
    const pt = BOTTOM - h - PHOTO_PAD;
    b.rect('bg-panel', 0, pt, SLIDE_WIDTH, SLIDE_HEIGHT - pt, panel);
    b.rect('rule-stripe', 0, pt - 30, SLIDE_WIDTH, 30, t.SC);
    addPriceTag(b, ctx, pt - 30 - 76 - 112);
    sticker(b, ctx, 250, pt - 4, t.SC, t.SCT, 300);
    const stack = stackAt(pt + PHOTO_PAD, fit.head, fit.body, options);
    addHeadline(b, ctx, fit.head, stack.firstHead, { fill: headFill, wrap, ls: 0, accentFill: [t.SC, WHITE, INK].find(color => contrastRatio(color, panel) >= 3.2 && color !== headFill) ?? headFill, maxLines: 3 });
    if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: bodyFill, wrap: 880, maxLines: 3 });
    if (ctx.cta && stack.ctaTop !== undefined) blockButton(b, ctx, stack.ctaTop, btn, btnFill, btnLabel, shadow);
    addMeta(b, ctx, t.OA);
    return { version: 1, ...canvasProp(input), background: { zoom: 1.2, focusX: 0.5, focusY: 0.35 }, elements: b.elements };
  }

  b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
  if (product) {
    const stackTop = BOTTOM - h;
    const cardY = G.ty(96), cardH = Math.min(G.pick(640, 440, G.sy(640)), stackTop - CARD_GAP - cardY), cardBottom = cardY + cardH;
    b.rect('bg-top', 0, 0, SLIDE_WIDTH, cardBottom - 156, t.AC);
    b.rect('rule-stripe', 0, cardBottom - 156, SLIDE_WIDTH, 36, t.SC);
    b.rect('deco-card-shadow', 100, cardY + 16, 912, cardH, t.TX, { rx: 40 });
    b.push({ id: 'product-card', kind: 'product', x: 84, y: cardY, width: 912, height: cardH, rx: 40, fill: WHITE, padding: 36, ...(input.product?.title || input.product?.price ? { infoHeight: 104 } : {}) });
    const title = input.product?.title?.trim(), price = input.product?.price?.trim();
    if (title) b.text('product-title', ellipsize(title, price ? 560 : 800, measureOf(ctx.fonts, ctx.body, 700, 30, 0)), 124, cardBottom - 42, { size: 30, weight: 700, fill: INK, family: ctx.body, wrap: price ? 580 : 800, maxLines: 1 });
    if (price) b.text('product-price', price, 956, cardBottom - 40, { size: 44, weight: 700, fill: contrastRatio(t.AC, WHITE) >= 3 ? t.AC : INK, anchor: 'end', family: ctx.head, maxLines: 1 });
    sticker(b, ctx, 250, cardBottom + 40, t.SC, t.SCT, 300);
    const stack = stackAt(BOTTOM - h, fit.head, fit.body, options);
    addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap, ls: 0, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: 2 });
    if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: 880, maxLines: 3 });
    if (ctx.cta && stack.ctaTop !== undefined) blockButton(b, ctx, stack.ctaTop, btn, btnFill, btnLabel, shadow);
    addMeta(b, ctx, t.TX);
    return { version: 1, ...canvasProp(input), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
  }

  b.rect('bg-top', 0, 0, SLIDE_WIDTH, topEnd, t.AC);
  b.rect('rule-stripe', 0, topEnd, SLIDE_WIDTH, 36, t.SC);
  const label = cover ? '01' : String(input.index).padStart(2, '0');
  b.text('deco-number', label, 60, topEnd - 18, { size: Math.min(600, Math.round(G.pick(560, 380, G.sy(560)))), weight: 700, fill: t.OA, family: ctx.head, ls: -10, opacity: 0.22 });
  sticker(b, ctx, 790, topEnd - 140, t.SC, t.SCT, 330);
  const stack = stackAt(topEnd + 36 + 90, fit.head, fit.body, options);
  addHeadline(b, ctx, fit.head, stack.firstHead, { fill: headFill, wrap, ls: 0, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: 3 });
  if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: bodyFill, wrap: 880, maxLines: 3 });
  if (ctx.cta && stack.ctaTop !== undefined) blockButton(b, ctx, stack.ctaTop, btn, btnFill, btnLabel, shadow);
  addMeta(b, ctx, t.TX);
  return { version: 1, ...canvasProp(input), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
}
