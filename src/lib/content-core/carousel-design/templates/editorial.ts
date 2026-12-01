import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf } from '../geometry';
import { contrastRatio } from '../../carousel-theme';
import { accentOver, canvasProp, addBody, addCta, addHeadline, addMeta, addPriceTag, addProductCard, ellipsize, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, stackAt, stackHeight, type Ctx, type DesignInput, type Fitted } from '../common';
import { WHITE } from '../theme';

const pad2 = (value: number) => String(value).padStart(2, '0');

/** Magazine furniture: triple rule, masthead (cover) or running head (inner pages). Returns where the page content may start. */
function masthead(b: LayoutBuilder, ctx: Ctx) {
  const { TX, ACI } = ctx.theme;
  const G = geoOf(ctx.input.format);
  const cover = ctx.position === 'cover';
  const host = ctx.input.site?.replace(/^https?:\/\//u, '').replace(/\/$/u, '').toUpperCase();
  if (cover) {
    b.rect('rule-a', 84, G.ty(92), 912, 4, TX);
    b.rect('rule-b', 84, G.ty(104), 912, 2, TX);
    const measure = measureOf(ctx.fonts, ctx.head, 700, 32, 9);
    b.text('brand-name', ellipsize(kickerText(ctx), 780, measure), 540 + 4, G.ty(164), { size: 32, weight: 700, fill: TX, family: ctx.head, ls: 9, anchor: 'middle', wrap: 800, maxLines: 1 });
    b.rect('rule-c', 84, G.ty(190), 912, 2, TX);
    b.text('deco-issue', `N° ${pad2(ctx.input.index + 1)}`, 84, G.ty(238), { size: 24, weight: 700, fill: TX, family: 'Inter, sans-serif', ls: 4, opacity: 0.7 });
    if (host) b.text('deco-site', host, 996, G.ty(238), { size: 24, weight: 700, fill: TX, family: 'Inter, sans-serif', ls: 4, anchor: 'end', opacity: 0.7 });
    return G.ty(250);
  }
  const measure = measureOf(ctx.fonts, ctx.head, 700, 24, 6);
  b.text('brand-name', ellipsize(kickerText(ctx), 560, measure), 84, G.ty(150), { size: 24, weight: 700, fill: TX, family: ctx.head, ls: 6, wrap: 600, maxLines: 1 });
  b.text('deco-issue', `N° ${pad2(ctx.input.index + 1)}`, 996, G.ty(150), { size: 24, weight: 700, fill: ACI, family: 'Inter, sans-serif', ls: 4, anchor: 'end' });
  b.rect('rule-c', 84, G.ty(172), 912, 2, TX);
  return G.ty(210);
}

function closeButton(b: LayoutBuilder, ctx: Ctx, top: number, height: number) {
  const { AC, ACD, OA } = ctx.theme;
  addCta(b, ctx, 84, top, { height, size: 28, ls: 3, radius: 0, fill: contrastRatio(OA, AC) >= 4.5 ? AC : ACD, label: OA, pad: 96, min: 260 });
}

export function buildEditorial(input: DesignInput): SlideLayout {
  const G = geoOf(input.format);
  const BOTTOM = G.by(1150), SLIDE_HEIGHT = G.height;
  const ctx = makeContext(input, { head: 'Playfair Display, serif', body: 'Inter, sans-serif' }, false);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const cover = position === 'cover';
  const headText = ctx.caps ? input.headline.toUpperCase() : input.headline;
  const ctaHeight = ctx.cta ? (kind === 'S' ? 76 : 68) : 0;
  const options = { bodyGap: kind === 'S' ? 52 : 44, ctaHeight, ctaGap: kind === 'S' ? 56 : 44 };
  const ruleAfterHead = (stack: ReturnType<typeof stackAt>, size: number) => stack.lastHead + Math.round(size * 0.2) + (kind === 'S' ? 24 : 20);

  if (kind !== 'P') b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);

  if (kind === 'S') {
    const limit = G.ty(cover ? 400 : 330);
    const fit = fitStack(ctx.fonts,
      { text: headText, family: ctx.head, weight: 700, from: cover ? 132 : 96, to: cover ? 60 : 56, step: 4, lh: 1.04, ls: -2, wrap: 912, maxLines: 4 },
      { text: input.body, family: ctx.body, weight: 400, from: 34, to: 28, step: 2, lh: 1.42, ls: 0, wrap: 720, maxLines: 5 },
      (head: Fitted, body: Fitted | undefined) => stackAt(limit, head, body, options).bottom <= BOTTOM);
    const slack = BOTTOM - stackAt(limit, fit.head, fit.body, options).bottom;
    const top = cover ? limit : limit + Math.round(Math.min(160, slack * 0.4));
    b.text('deco-number', pad2(input.index + 1), 996, G.by(1156), { size: 360, weight: 700, fill: t.AC, family: ctx.head, ls: -10, anchor: 'end', opacity: 0.12 });
    masthead(b, ctx);
    const stack = stackAt(top, fit.head, fit.body, options);
    addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap: 912, ls: -2, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }) });
    b.rect('rule-h', 84, ruleAfterHead(stack, fit.head.size), 96, 6, t.AC);
    if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: 720, maxLines: 5 });
    if (ctx.cta && stack.ctaTop !== undefined) closeButton(b, ctx, stack.ctaTop, ctaHeight);
    b.rect('rule-d', 84, G.by(1196), 912, 2, t.TX, { opacity: 0.5 });
    addMeta(b, ctx, t.TX);
    return { version: 1, ...canvasProp(input), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
  }

  // P and C: a framed window under the masthead, the copy below it, bottom-anchored.
  const product = kind === 'C';
  const winTop = G.pick(cover ? 250 : 210, cover ? 200 : 170, G.ty(cover ? 250 : 210));
  const minWindow = G.pick(product ? 520 : 420, product ? 300 : 230, G.sy(product ? 520 : 420));
  const fit = fitStack(ctx.fonts,
    { text: headText, family: ctx.head, weight: 700, from: product ? 64 : 72, to: product ? 48 : 52, step: 4, lh: 1.06, ls: -1, wrap: 912, maxLines: product ? 2 : 3 },
    { text: input.body, family: ctx.body, weight: 400, from: product ? 28 : 30, to: 26, step: 2, lh: 1.42, ls: 0, wrap: 840, maxLines: 2 },
    (head: Fitted, body: Fitted | undefined) => BOTTOM - stackHeight(head, body, options) - 56 - winTop >= minWindow);
  const height = stackHeight(fit.head, fit.body, options);
  const stackTop = BOTTOM - height;
  const winBottom = stackTop - 56;
  const winH = winBottom - winTop;
  if (product) {
    addProductCard(b, ctx, { x: 84, y: winTop, width: 912, height: winH, rx: 0, fill: WHITE, pad: 36 });
  } else {
    b.rect('bg-top', 0, 0, SLIDE_WIDTH, winTop, t.BG);
    b.rect('bg-left', 0, winTop, 84, winH, t.BG);
    b.rect('bg-right', 996, winTop, 84, winH, t.BG);
    b.rect('bg-bottom', 0, winBottom, SLIDE_WIDTH, SLIDE_HEIGHT - winBottom, t.BG);
    if (winH >= G.pick(520, 360, G.sy(520))) addPriceTag(b, ctx, winBottom - 24 - 112, { x: 108, width: 864 });
  }
  b.rect('rule-e', 84, winTop - 2, 912, 2, t.TX);
  b.rect('rule-f', 84, winBottom, 912, 2, t.TX);
  masthead(b, ctx);
  const stack = stackAt(stackTop, fit.head, fit.body, options);
  addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap: 912, ls: -1, accentFill: accentOver(b, t.AT, { x: 84, y: stack.firstHead - fit.head.size, width: 912, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: product ? 2 : 3 });
  b.rect('rule-h', 84, ruleAfterHead(stack, fit.head.size), 96, 5, t.AC);
  if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: 840, maxLines: 2 });
  if (ctx.cta && stack.ctaTop !== undefined) closeButton(b, ctx, stack.ctaTop, ctaHeight);
  addMeta(b, ctx, t.TX);
  return { version: 1, ...canvasProp(input), background: { zoom: 1.45, focusX: 0.5, focusY: 0.38 }, elements: b.elements };
}
