import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf } from '../geometry';
import { contrastRatio } from '../../carousel-theme';
import { accentOver, addCta, canvasProp, addMeta, addPriceTag, ellipsize, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, stackAt, stackHeight, type DesignInput, type Fitted } from '../common';
import { INK, mix, reach, WHITE } from '../theme';

const CARD_X = 96, CARD_W = 888;
const WIN_X = 132, WIN_W = 816;

/** A white print on a coloured table, with a strip of tape: the photo (or the art) sits in the window. */
export function buildGalleryFrame(input: DesignInput): SlideLayout {
  const G = geoOf(input.format), SLIDE_HEIGHT = G.height;
  const CARD_Y = G.ty(120), CARD_B = G.by(1180), WIN_Y = G.ty(156), TEXT_BOTTOM = G.by(1148);
  const ctx = makeContext(input, { head: 'PT Serif, serif', body: 'PT Serif, serif' }, false);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const photo = kind === 'P', product = kind === 'C';
  const headText = ctx.caps ? input.headline.toUpperCase() : input.headline;
  // The table: the brand accent, deepened until the footer ink reads on it.
  const wanted = contrastRatio(t.AC, WHITE) < 1.5 ? t.SC : t.AC;
  const ink0 = contrastRatio(INK, wanted) >= contrastRatio(WHITE, wanted) ? INK : WHITE;
  const table = reach(wanted, ink0, 4.6);
  const tableInk = contrastRatio(INK, table) >= contrastRatio(WHITE, table) ? INK : WHITE;
  const tape = contrastRatio(t.SC, table) >= 1.35 && t.SC.toLowerCase() !== table.toLowerCase() ? t.SC : '#FFE8A3';
  const captionInk = '#1B1B1B', captionBody = '#3A3A3A';
  const kickerInk = reach(wanted, WHITE, 4.6) === wanted ? wanted : reach(wanted, WHITE, 4.6);
  const accentInk = reach(wanted, WHITE, 3.6);

  const maxWin = G.my(product ? 930 : 860);
  const ctaH = ctx.cta ? 56 : 0;
  const options = { bodyGap: 22, ctaHeight: ctaH, ctaGap: 24 };
  const headSpec = product ? { from: 56, to: 38, lines: 2 } : { from: 68, to: 40, lines: 2 };
  const bodySpec = { from: 30, to: 24, lines: 2 };
  const fit = fitStack(ctx.fonts,
    { text: headText, family: ctx.head, weight: 700, from: headSpec.from, to: headSpec.to, step: 2, lh: 1.14, ls: 0, wrap: WIN_W, maxLines: headSpec.lines },
    { text: product && !ctx.cta ? '' : input.body, family: ctx.body, weight: 400, from: bodySpec.from, to: bodySpec.to, step: 2, lh: 1.36, ls: 0, wrap: WIN_W, maxLines: bodySpec.lines },
    (head: Fitted, body: Fitted | undefined) => {
      const kicker = product ? 44 : 50;
      const winBottom = TEXT_BOTTOM - stackHeight(head, body, options) - kicker - 56;
      return Math.min(maxWin, winBottom) - WIN_Y >= G.sy(500);
    });
  const kickerH = product ? 44 : 50;
  const stackH = stackHeight(fit.head, fit.body, options);
  const winBottom = Math.min(maxWin, TEXT_BOTTOM - stackH - kickerH - 56);
  const winH = winBottom - WIN_Y;
  const capTop = winBottom + 56;

  if (!photo) {
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, table);
    b.rect('deco-shadow', CARD_X + 14, CARD_Y + 18, CARD_W, CARD_B - CARD_Y, '#000000', { rx: 8, opacity: 0.24 });
    b.rect('bg-card', CARD_X, CARD_Y, CARD_W, CARD_B - CARD_Y, WHITE, { rx: 8 });
  }
  // The window: for a photo, a hole in the print (the photo shows through); otherwise art or the product picture.
  if (photo) {
    // The picture is the slide background, so the table and the print are drawn around the window as strips.
    b.rect('mat-top', 0, 0, SLIDE_WIDTH, CARD_Y, table);
    b.rect('mat-bottom', 0, CARD_B, SLIDE_WIDTH, SLIDE_HEIGHT - CARD_B, table);
    b.rect('mat-left', 0, CARD_Y, CARD_X, CARD_B - CARD_Y, table);
    b.rect('mat-right', CARD_X + CARD_W, CARD_Y, SLIDE_WIDTH - CARD_X - CARD_W, CARD_B - CARD_Y, table);
    b.rect('deco-shadow', CARD_X + CARD_W, CARD_Y + 18, 14, CARD_B - CARD_Y, '#000000', { opacity: 0.2 });
    b.rect('deco-shadow-b', CARD_X + 14, CARD_B, CARD_W, 18, '#000000', { opacity: 0.2 });
    b.rect('bg-ring-top', CARD_X, CARD_Y, CARD_W, WIN_Y - CARD_Y, WHITE);
    b.rect('bg-ring-left', CARD_X, WIN_Y, WIN_X - CARD_X, winH, WHITE);
    b.rect('bg-ring-right', WIN_X + WIN_W, WIN_Y, CARD_X + CARD_W - WIN_X - WIN_W, winH, WHITE);
    b.rect('bg-caption', CARD_X, winBottom, CARD_W, CARD_B - winBottom, WHITE);
    addPriceTag(b, ctx, winBottom - 20 - 112, { x: WIN_X + 20, width: WIN_W - 40 });
  } else if (product) {
    b.rect('bg-window', WIN_X, WIN_Y, WIN_W, winH, '#F2F2F2');
    b.push({ id: 'product-card', kind: 'product', x: WIN_X, y: WIN_Y, width: WIN_W, height: winH, fill: '#F2F2F2', padding: 32 });
  } else {
    b.rect('bg-window', WIN_X, WIN_Y, WIN_W, winH, t.SC.toLowerCase() === table.toLowerCase() ? mix(table, WHITE, 0.25) : t.SC);
    b.circle('deco-circle', WIN_X + WIN_W / 2, WIN_Y + winH / 2, Math.min(250, winH / 2 - 36), WHITE, 0.94);
    const label = String(input.index + 1).padStart(2, '0');
    const numSize = Math.min(300, Math.round(winH * 0.46));
    b.text('deco-number', label, WIN_X + WIN_W / 2, WIN_Y + winH / 2 + Math.round(numSize * 0.35), { size: numSize, weight: 700, fill: table, family: ctx.head, ls: -6, anchor: 'middle' });
  }
  b.rect('deco-tape', 440, CARD_Y - 28, 200, 56, tape, { rx: 4, opacity: 0.88, rotate: { deg: -4, cx: 540, cy: CARD_Y } });

  const ink = captionInk;
  if (!product) {
    const measure = measureOf(ctx.fonts, ctx.head, 700, 22, 4);
    b.text('brand-name', ellipsize(kickerText(ctx), 640, measure), WIN_X, capTop - 16, { size: 22, weight: 700, fill: kickerInk, family: ctx.head, ls: 4, wrap: 700, maxLines: 1 });
  } else {
    const title = input.product?.title?.trim(), price = input.product?.price?.trim();
    if (title) b.text('product-title', ellipsize(title, price ? 540 : 800, measureOf(ctx.fonts, ctx.body, 700, 28, 0)), WIN_X, winBottom + 52, { size: 28, weight: 700, fill: INK, family: ctx.body, wrap: price ? 560 : 800, maxLines: 1 });
    if (price) b.text('product-price', price, WIN_X + WIN_W, winBottom + 56, { size: 40, weight: 700, fill: reach(wanted, WHITE, 4.5), anchor: 'end', family: ctx.head, maxLines: 1 });
  }
  const top = capTop + kickerH - 8;
  const stack = stackAt(top, fit.head, fit.body, options);
  b.text('headline', headText, WIN_X, stack.firstHead, {
    size: fit.head.size, lh: fit.head.lh, weight: 700, fill: ink, family: ctx.head, ls: 0, wrap: WIN_W, maxLines: headSpec.lines,
    accentWords: input.accentWords, accentFill: accentInk,
  });
  if (fit.body && stack.bodyFirst !== undefined) b.text('body', input.body, WIN_X, stack.bodyFirst, { size: fit.body.size, lh: fit.body.lh, weight: 400, fill: captionBody, family: ctx.body, ls: 0, wrap: WIN_W, maxLines: bodySpec.lines });
  if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, WIN_X, stack.ctaTop, { height: ctaH, size: 24, ls: 1.5, fill: reach(wanted, t.OA, 4.6) === wanted ? wanted : reach(wanted, t.OA, 4.6), label: t.OA, pad: 64, min: 200 });
  addMeta(b, ctx, tableInk);
  void position; void accentOver;
  return { version: 1, ...canvasProp(input), background: { zoom: 1.3, focusX: 0.5, focusY: 0.2 }, elements: b.elements };
}
