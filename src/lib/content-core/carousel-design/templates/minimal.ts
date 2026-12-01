import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf, type Geo } from '../geometry';
import { accentOver, addPriceTag, canvasProp, ellipsize, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, stackAt, stackHeight, type Ctx, type DesignInput, type Fitted } from '../common';
import { INK, reach, WHITE } from '../theme';

const CX = 540;

/** Four hairlines inset 48: the whole identity of the template is air and a thin frame. */
function frame(b: LayoutBuilder, fill: string, opacity: number, G: Geo) {
  const top = G.ft(48), bottom = G.fb(1300);
  b.rect('rule-t', 48, top, 984, 2, fill, { opacity });
  b.rect('rule-b', 48, bottom, 984, 2, fill, { opacity });
  b.rect('rule-l', 48, top, 2, bottom + 2 - top, fill, { opacity });
  b.rect('rule-r', 1030, top, 2, bottom + 2 - top, fill, { opacity });
}

/** Centred footer: counter in the middle (or the contact line on the last slide), logo bottom right. */
function meta(b: LayoutBuilder, ctx: Ctx, ink: string) {
  const input = ctx.input;
  const Y = geoOf(input.format).by(1246);
  b.text('counter', `${String(input.index + 1).padStart(2, '0')} / ${String(input.total).padStart(2, '0')}`, CX, Y, { size: 26, weight: 700, fill: ink, ls: 3, family: 'Arial,sans-serif', anchor: 'middle', opacity: 0.8, ...(ctx.contact ? { hidden: true } : {}) });
  // With a logo bottom right the contact line moves to the left margin (as in every other template): centred it ran under the logo.
  if (ctx.contact && input.logoAssetId) b.text('brand-address', ellipsize(ctx.contact, 560, measureOf(ctx.fonts, 'Arial,sans-serif', 700, 24, 1)), 84, Y, { size: 24, weight: 700, fill: ink, ls: 1, family: 'Arial,sans-serif', wrap: 600, maxLines: 1, opacity: 0.9 });
  else if (ctx.contact) b.text('brand-address', ellipsize(ctx.contact, 760, measureOf(ctx.fonts, 'Arial,sans-serif', 700, 24, 1)), CX, Y, { size: 24, weight: 700, fill: ink, ls: 1, family: 'Arial,sans-serif', anchor: 'middle', wrap: 800, maxLines: 1, opacity: 0.9 });
  b.text('brand-footer', input.brandName, 996, Y, { size: 24, weight: 700, fill: ink, anchor: 'end', family: 'Arial,sans-serif', opacity: 0.9, hidden: true });
  if (input.logoAssetId) b.push({ id: 'logo', kind: 'logo', assetId: input.logoAssetId, x: 676, y: Y - 32, width: 320, height: 46, align: 'end' });
}

export function buildMinimal(input: DesignInput): SlideLayout {
  const G = geoOf(input.format), BOTTOM = G.by(1150), SLIDE_HEIGHT = G.height;
  const ctx = makeContext(input, { head: 'Lora, serif', body: 'Inter, sans-serif' }, false);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const photo = kind === 'P', product = kind === 'C';
  const headText = ctx.caps ? input.headline.toUpperCase() : input.headline;
  const ctaH = ctx.cta ? 40 : 0;
  const options = { bodyGap: photo || product ? 40 : 56, ctaHeight: ctaH, ctaGap: 44 };
  const wrap = photo ? 700 : product ? 700 : 780;
  const bodyWrap = photo ? 700 : 700;
  const headRange = photo ? { from: 56, to: 44, lines: 2 } : product ? { from: 52, to: 40, lines: 2 } : { from: position === 'cover' ? 96 : 80, to: 52, lines: 4 };
  const bodyRange = photo ? { from: 28, to: 26, lines: 3 } : product ? { from: 26, to: 26, lines: 3 } : { from: 32, to: 26, lines: 4 };
  const kickerH = photo ? 56 : 74; // kicker + hairline above the headline (cap-top offset)
  const fit = fitStack(ctx.fonts,
    { text: headText, family: ctx.head, weight: 400, from: headRange.from, to: headRange.to, step: 4, lh: 1.14, ls: 0, wrap, maxLines: headRange.lines },
    { text: input.body, family: ctx.body, weight: 400, from: bodyRange.from, to: bodyRange.to, step: 2, lh: 1.5, ls: 0, wrap: bodyWrap, maxLines: bodyRange.lines },
    (head: Fitted, body: Fitted | undefined) => {
      const h = kickerH + stackHeight(head, body, options);
      return photo ? h + 112 <= 600 : product ? BOTTOM - h - G.ty(120) - 56 >= G.pick(480, 270, G.sy(480)) : h <= G.pick(900, 780, G.sy(900));
    });
  const stackH = kickerH + stackHeight(fit.head, fit.body, options);

  let blockTop: number;
  if (photo) {
    blockTop = Math.max(G.pick(560, 300, G.my(560)), G.by(1160) - 112 - stackH) + 56; // plaque padding 56
    const plaqueTop = blockTop - 56;
    frame(b, WHITE, 0.7, G);
    const gradTop = G.by(1000) - G.pick(0, 0, 330);
    b.gradient('bg-grad', 0, gradTop, SLIDE_WIDTH, SLIDE_HEIGHT - gradTop, '#071018', 0, 0.88, 'down');
    addPriceTag(b, ctx, plaqueTop - 20 - 112, { x: 130, width: 820 });
    b.rect('panel-plaque', 150, plaqueTop, 780, G.by(1160) - plaqueTop, t.BG, { opacity: 0.97 });
    b.rect('rule-p', 150, plaqueTop, 780, 4, t.AC);
  } else if (product) {
    blockTop = BOTTOM - stackH;
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
    frame(b, t.TX, 0.35, G);
    const cardY = G.ty(120), cardH = blockTop - 56 - cardY;
    const title = input.product?.title?.trim(), price = input.product?.price?.trim();
    b.push({ id: 'product-card', kind: 'product', x: 160, y: cardY, width: 760, height: cardH, fill: WHITE, padding: 40, ...(title || price ? { infoHeight: 96 } : {}) });
    if (title) b.text('product-title', ellipsize(title, price ? 440 : 660, measureOf(ctx.fonts, ctx.body, 700, 28, 0)), 200, cardY + cardH - 38, { size: 28, weight: 700, fill: INK, family: ctx.body, wrap: price ? 460 : 680, maxLines: 1 });
    if (price) b.text('product-price', price, 880, cardY + cardH - 36, { size: 40, weight: 700, fill: reach(t.AC, WHITE, 4.5), anchor: 'end', family: ctx.head, maxLines: 1 });
  } else {
    blockTop = Math.round((G.by(1170) + G.dt - stackH) / 2) + 40;
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
    frame(b, t.TX, 0.35, G);
  }

  const kickerY = blockTop + 24;
  const plaqueBox = { x: 150, y: kickerY - 30, width: 780, height: 60 };
  const kickerFill = photo ? accentOver(b, t.ACI, plaqueBox, 4.6) : t.ACI;
  b.text('brand-name', ellipsize(kickerText(ctx), 640, measureOf(ctx.fonts, ctx.head, 700, photo ? 22 : 24, 8)), CX + 4, kickerY, { size: photo ? 24 : 24, weight: 700, fill: kickerFill, family: ctx.head, ls: 8, anchor: 'middle', wrap: 680, maxLines: 1 });
  if (!photo) b.rect('rule-m', 500, kickerY + 26, 80, 3, t.AC);
  const stack = stackAt(blockTop + kickerH, fit.head, fit.body, options);
  const head = { x: CX, size: fit.head.size, lh: fit.head.lh };
  b.text('headline', headText, head.x, stack.firstHead, { size: head.size, lh: head.lh, weight: 400, fill: photo ? t.TX : t.TX, family: ctx.head, ls: 0, anchor: 'middle', wrap, maxLines: headRange.lines, accentWords: input.accentWords, accentFill: accentOver(b, t.AT, { x: CX - wrap / 2, y: stack.firstHead - fit.head.size, width: wrap, height: stack.lastHead - stack.firstHead + fit.head.size }, 4.6) });
  if (fit.body && stack.bodyFirst !== undefined) b.text('body', input.body, CX, stack.bodyFirst, { size: fit.body.size, lh: fit.body.lh, weight: 400, fill: t.BD, family: ctx.body, ls: 0, anchor: 'middle', wrap: bodyWrap, maxLines: bodyRange.lines });
  if (ctx.cta && stack.ctaTop !== undefined) {
    const label = ctx.cta;
    const width = Math.round(measureOf(ctx.fonts, ctx.head, 700, 28, 4)(label));
    const y = stack.ctaTop + 28;
    b.text('cta-label', label, CX + 2, y, { size: 28, weight: 700, fill: t.TX, family: ctx.head, ls: 4, anchor: 'middle', wrap: 900, maxLines: 1 });
    b.rect('cta-button', CX - Math.round(width / 2), y + 14, width, 3, t.AC);
  }
  meta(b, ctx, photo ? WHITE : t.TX);
  void INK;
  return { version: 1, ...canvasProp(input), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
}
