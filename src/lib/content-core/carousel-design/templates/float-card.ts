import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf } from '../geometry';
import { contrastRatio, ensureContrast } from '../../carousel-theme';
import { accentOver, canvasProp, addBody, addCta, addSwipeCue, addHeadline, addMeta, addPriceTag, addProductCard, ellipsize, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, stackAt, stackHeight, type Ctx, type DesignInput, type Fitted } from '../common';
import { INK, mix, WHITE } from '../theme';

const CARD_X = 48;
const CARD_W = 984;
const TEXT_X = 96;
const TEXT_WRAP = 840;
const CHIP_TOP = 44;
const CHIP_H = 48;
const HEAD_TOP = CHIP_TOP + CHIP_H + 40;
const PAD_BOTTOM = 52;

function glow(b: LayoutBuilder, ctx: Ctx) {
  const G = geoOf(ctx.input.format);
  const { AC, SC } = ctx.theme;
  const light = ctx.theme.tone === 'light';
  b.gradient('bg-glow', 0, 0, SLIDE_WIDTH, G.my(760), AC, light ? 0.16 : 0.3, 0, 'down');
  b.orb('orb-1', 900, 150, 460, AC, light ? 0.3 : 0.42);
  b.orb('orb-2', 110, G.by(1040), 400, SC, light ? 0.26 : 0.34);
}

function chip(b: LayoutBuilder, ctx: Ctx, y: number) {
  const measure = measureOf(ctx.fonts, ctx.head, 700, 24, 2);
  const text = ellipsize(kickerText(ctx), 560, measure);
  const width = Math.round(measure(text)) + 48;
  b.rect('deco-chip', TEXT_X, y, width, CHIP_H, ctx.theme.AC, { rx: 24 });
  b.text('brand-name', text, TEXT_X + 24, y + 32, { size: 24, weight: 700, fill: ctx.theme.OA, family: ctx.head, ls: 2, wrap: 640, maxLines: 1 });
}

export function buildFloatCard(input: DesignInput): SlideLayout {
  const G = geoOf(input.format), SLIDE_HEIGHT = G.height;
  const ctx = makeContext(input, { head: 'Manrope, sans-serif', body: 'Manrope, sans-serif' }, false);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const ctaHeight = ctx.cta ? 72 : 0;
  const ctaGap = 40;
  const options = { bodyGap: 26, ctaHeight, ctaGap };
  // The card is the theme surface when white text reads on it, otherwise a white card with dark copy.
  const surfaceOk = contrastRatio(t.TX, t.BG) >= 7;
  // Cover and closing of plain slides flood the slide with the brand colour; the card keeps the brand surface.
  const flood = kind === 'S' && position !== 'middle';
  const cardFill = kind === 'P' ? (surfaceOk ? t.BG : WHITE) : flood ? t.BG : t.tone === 'dark' ? mix(t.BG, WHITE, 0.09) : WHITE;
  const useBg = kind === 'P' ? surfaceOk : flood || t.tone === 'dark';
  const shadowFill = flood ? (contrastRatio(t.SC, t.ACD) >= 1.6 ? t.SC : t.TX) : t.AC;
  const ink = useBg ? t.TX : INK;
  const bodyInk = useBg ? t.BD : '#333333';
  const accentFill = useBg ? t.AT : ensureContrast(t.AC, WHITE, 3);
  const headMax = kind === 'C' ? 64 : kind === 'S' ? (position === 'cover' ? 108 : 92) : position === 'cover' ? 88 : 76;
  const headMin = kind === 'C' ? 46 : 48;
  // The cover's round next-arrow sits in the card's lower right corner: the body stops short of it.
  const bodyWrap = kind !== 'C' && position === 'cover' && !ctx.cta ? TEXT_WRAP - 120 : TEXT_WRAP;
  const spec = (maxHeight: number) => fitStack(ctx.fonts,
    { text: input.headline, family: ctx.head, weight: 700, from: headMax, to: headMin, step: 4, lh: 1.08, ls: -1, wrap: TEXT_WRAP, maxLines: kind === 'C' ? 2 : 3 },
    { text: input.body, family: ctx.body, weight: 400, from: kind === 'C' ? 30 : 32, to: 26, step: 2, lh: 1.42, ls: 0, wrap: bodyWrap, maxLines: kind === 'C' ? 2 : 3 },
    (head: Fitted, body: Fitted | undefined) => stackHeight(head, body, options) <= maxHeight);

  if (kind === 'C') {
    const cardTop0 = G.ty(72);
    const fit = spec(G.by(1160) - G.pick(760, 480, G.sy(760)) - 48 - 40);
    const stackH = stackHeight(fit.head, fit.body, options);
    const chipY = G.by(1160) - stackH - 40 - CHIP_H;
    const cardH = Math.min(G.pick(640, 440, G.sy(640)), chipY - 44 - cardTop0);
    if (cardH < G.pick(520, 330, G.sy(520))) throw new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
    glow(b, ctx);
    b.rect('deco-shadow', CARD_X + 16, cardTop0 + 16, CARD_W, cardH, t.AC, { rx: 44 });
    addProductCard(b, ctx, { x: CARD_X, y: cardTop0, width: CARD_W, height: cardH, rx: 44, pad: 40 });
    chip(b, ctx, chipY);
    const stack = stackAt(chipY + CHIP_H + 40, fit.head, fit.body, options);
    addHeadline(b, ctx, fit.head, stack.firstHead, { fill: t.TX, wrap: TEXT_WRAP, accentFill: accentOver(b, t.AT, { x: TEXT_X, y: stack.firstHead - fit.head.size, width: TEXT_WRAP, height: fit.head.size * 2.2 }), maxLines: 2 });
    if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: t.BD, wrap: TEXT_WRAP, maxLines: 2 });
    if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, TEXT_X, stack.ctaTop, { height: ctaHeight, size: 28, ls: 1.5, fill: t.AC, label: t.OA, pad: 80 });
    addMeta(b, ctx, t.TX);
    return { version: 1, ...canvasProp(input), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
  }

  const maxCardH = kind === 'P' ? G.by(1190) - G.pick(520, 300, G.sy(520)) : G.pick(1000, 880, G.sy(1000));
  const fit = spec(maxCardH - HEAD_TOP - PAD_BOTTOM);
  const stackH = stackHeight(fit.head, fit.body, options);
  const natural = HEAD_TOP + stackH + PAD_BOTTOM;
  // Plain slides get a taller card; the copy then sits a little lower inside it.
  const cardH = kind === 'S' ? Math.max(natural, G.pick(700, 520, G.sy(700))) : natural;
  const inset = kind === 'S' ? Math.round((cardH - natural) * 0.5) : 0;
  const cardTop = kind === 'P' ? G.by(1190) - cardH : Math.round((G.ty(120) + G.by(1170) - cardH) / 2) - 8;
  if (kind === 'S' && flood) {
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.ACD);
    b.circle('orb-1', 930, 130, 430, mix(t.ACD, WHITE, 0.1));
    b.circle('orb-2', 80, G.by(1130), 360, mix(t.ACD, '#000000', 0.12));
  } else if (kind === 'S') {
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
    glow(b, ctx);
  } else {
    b.gradient('bg-grad', 0, G.by(1030), SLIDE_WIDTH, 320, '#071018', 0, 0.9, 'down');
    addPriceTag(b, ctx, cardTop - 16 - 112 - 20);
  }
  b.rect('deco-shadow', CARD_X + 16, cardTop + 16, CARD_W, cardH, shadowFill, { rx: 44 });
  b.rect('panel-card', CARD_X, cardTop, CARD_W, cardH, cardFill, { rx: 44 });
  if (position === 'middle') b.text('deco-number', String(input.index).padStart(2, '0'), CARD_X + CARD_W - 48, cardTop + CHIP_TOP + 40, { size: 60, weight: 700, fill: ink, family: ctx.head, ls: 2, anchor: 'end', opacity: 0.4 });
  chip(b, ctx, cardTop + CHIP_TOP);
  const stack = stackAt(cardTop + HEAD_TOP + inset, fit.head, fit.body, options);
  addHeadline(b, ctx, fit.head, stack.firstHead, { x: TEXT_X, fill: ink, wrap: TEXT_WRAP, accentFill, maxLines: 3 });
  if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { x: TEXT_X, fill: bodyInk, wrap: bodyWrap, maxLines: 3 });
  if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, TEXT_X, stack.ctaTop, { height: ctaHeight, size: 28, ls: 1.5, fill: t.AC, label: t.OA, pad: 80 });
  if (position === 'cover' && !ctx.cta) addSwipeCue(b, CARD_X + CARD_W - 96, cardTop + cardH - 88, 44, t.AC, t.OA);
  addMeta(b, ctx, flood ? t.OA : kind === 'P' ? WHITE : t.TX);
  return { version: 1, ...canvasProp(input), background: { zoom: 1.25, focusX: 0.5, focusY: 0.9 }, elements: b.elements };
}
