import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf } from '../geometry';
import { accentOver, canvasProp, addBody, addCta, addSwipeCue, addHeadline, addMeta, addPriceTag, addProductCard, ellipsize, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, stackAt, stackHeight, type Ctx, type DesignInput, type Fitted } from '../common';
import { DARK, lift, mix, WHITE } from '../theme';

/** Soft layered light: gradients and stacked translucent circles, never a hard-edged blob. */
function aurora(b: LayoutBuilder, ctx: Ctx) {
  const G = geoOf(ctx.input.format);
  const { AC, SC } = ctx.theme;
  const light = ctx.theme.tone === 'light';
  const k = light ? 0.55 : 1;
  b.gradient('bg-glow-a', 0, 0, SLIDE_WIDTH, G.my(980), AC, 0.42 * k, 0, 'down');
  b.gradient('bg-glow-b', 0, G.my(560), SLIDE_WIDTH, G.height - G.my(560), SC, 0.34 * k, 0, 'up');
  b.orb('orb-1', 150, 230, 560, AC, 0.55 * k, 10);
  b.orb('orb-2', 960, G.by(1130), 520, SC, 0.5 * k, 10);
  [300, 200, 110].forEach((height, i) => b.rect(`bg-streak-${i + 1}`, -240, G.my(470) - height / 2, 1600, height, WHITE, { opacity: light ? 0.1 : 0.035, rotate: { deg: -17, cx: 540, cy: G.my(470) } }));
}

export function buildAurora(input: DesignInput): SlideLayout {
  const G = geoOf(input.format);
  const ctx = makeContext(input, { head: 'Manrope, sans-serif', body: 'Manrope, sans-serif' }, false);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const photo = kind === 'P';
  const light = t.tone === 'light' && !photo;
  const ink = photo ? WHITE : t.TX;
  const bodyInk = photo ? '#E9E9E9' : t.BD;
  const accentFill = photo ? lift(t.AC, mix(DARK, WHITE, 0.3), 3.2) : light ? lift(t.AT, mix(t.BG, WHITE, 0.6), 4) : lift(t.AC, mix(mix(t.BG, t.AC, 0.55), DARK, 0.4), 3.8);
  const cardX = photo ? 48 : 60, cardW = 1080 - 2 * cardX;
  const textX = cardX + 60, wrap = cardW - 120;
  const ctaHeight = ctx.cta ? 76 : 0;
  const options = { bodyGap: 26, ctaHeight, ctaGap: 40 };
  const withRule = kind !== 'C';
  // The cover's round next-arrow sits in the card's lower right corner: the body stops short of it.
  const cue = kind !== 'C' && position === 'cover' && !ctx.cta;
  const bodyWrap = cue ? wrap - 120 : wrap;
  const headTop = 48 + 48 + (withRule ? 36 + 6 : 0) + G.pick(40, 30, 40);
  const padBottom = G.pick(56, 44, 56);
  const headMax = kind === 'C' ? 60 : kind === 'S' ? (position === 'cover' ? 104 : 88) : position === 'cover' ? 88 : 76;
  const cTop = G.pick(696, 470, G.my(696));
  const maxCardH = kind === 'P' ? G.by(1190) - G.pick(600, 330, G.my(600)) : kind === 'C' ? G.by(1190) - cTop : G.pick(1000, 880, G.sy(1000));
  const fit = fitStack(ctx.fonts,
    { text: input.headline, family: ctx.head, weight: 700, from: headMax, to: kind === 'C' ? G.pick(46, 40, 46) : 50, step: 4, lh: 1.08, ls: -1, wrap, maxLines: kind === 'C' ? 2 : 4 },
    { text: input.body, family: ctx.body, weight: 400, from: kind === 'C' ? 30 : 32, to: G.pick(26, kind === 'C' ? 26 : 26, 26), step: 2, lh: 1.42, ls: 0, wrap: bodyWrap, maxLines: kind === 'C' ? 2 : 4 },
    (head: Fitted, body: Fitted | undefined) => headTop + stackHeight(head, body, options) + padBottom <= maxCardH);
  const stackH = stackHeight(fit.head, fit.body, options);
  const natural = headTop + stackH + padBottom;
  const cardH = kind === 'S' ? Math.max(natural, G.pick(700, 520, G.sy(700))) : natural;
  const inset = kind === 'S' ? Math.round((cardH - natural) * 0.5) : 0;
  const cardTop = kind === 'C' ? cTop : kind === 'P' ? G.by(1190) - cardH : Math.round((G.by(1290) + G.dt - cardH) / 2) - 6;

  if (photo) {
    b.rect('bg-veil', 0, 0, SLIDE_WIDTH, G.height, DARK, { opacity: 0.25 });
    // Under the card, never behind it: a scrim that ended mid-card would show as a seam in the translucent glass.
    b.gradient('bg-grad', 0, G.by(1190), SLIDE_WIDTH, G.height - G.by(1190), DARK, 0.62, 0.8, 'down');
    addPriceTag(b, ctx, cardTop - 20 - 112);
  } else {
    b.rect('base', 0, 0, SLIDE_WIDTH, G.height, t.BG);
    aurora(b, ctx);
  }
  if (kind === 'C') addProductCard(b, ctx, { x: 84, y: G.ty(96), width: 912, height: cardTop - 40 - G.ty(96), rx: 40 });
  // Glass: a faint bright rim around a translucent sheet.
  const edge = photo ? { fill: WHITE, opacity: 0.18 } : light ? { fill: WHITE, opacity: 0.9 } : { fill: WHITE, opacity: 0.15 };
  const sheet = photo ? { fill: DARK, opacity: 0.62 } : light ? { fill: WHITE, opacity: 0.58 } : { fill: DARK, opacity: 0.42 };
  b.rect('deco-card-edge', cardX - 2, cardTop - 2, cardW + 4, cardH + 4, edge.fill, { rx: 50, opacity: edge.opacity });
  b.rect('panel-card', cardX, cardTop, cardW, cardH, sheet.fill, { rx: 48, opacity: sheet.opacity });
  if (position === 'middle') b.text('deco-number', String(input.index).padStart(2, '0'), cardX + cardW - 60, cardTop + 48 + 40, { size: 60, weight: 700, fill: photo ? WHITE : t.TX, family: ctx.head, ls: 2, anchor: 'end', opacity: 0.45 });
  const chipMeasure = measureOf(ctx.fonts, ctx.head, 700, 24, 2);
  const chipText = ellipsize(kickerText(ctx), 560, chipMeasure);
  const chipY = cardTop + 48;
  b.rect('deco-chip', textX, chipY, Math.round(chipMeasure(chipText)) + 48, 48, t.AC, { rx: 24 });
  b.text('brand-name', chipText, textX + 24, chipY + 32, { size: 24, weight: 700, fill: t.OA, family: ctx.head, ls: 2, wrap: 640, maxLines: 1 });
  if (withRule) b.rect('rule-m', textX, chipY + 48 + 36, 64, 6, t.SC, { rx: 3 });
  const stack = stackAt(cardTop + headTop + inset, fit.head, fit.body, options);
  addHeadline(b, ctx, fit.head, stack.firstHead, { x: textX, fill: ink, wrap, accentFill: accentOver(b, accentFill, { x: textX, y: stack.firstHead - fit.head.size, width: wrap, height: stack.lastHead - stack.firstHead + fit.head.size }), maxLines: kind === 'C' ? 2 : 4 });
  if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { x: textX, fill: bodyInk, wrap: bodyWrap, maxLines: kind === 'C' ? 2 : 4 });
  if (ctx.cta && stack.ctaTop !== undefined) addCta(b, ctx, textX, stack.ctaTop, { height: 76, size: 30, ls: 1.5, fill: t.AC, label: t.OA, pad: 88 });
  if (cue) addSwipeCue(b, cardX + cardW - 96, cardTop + cardH - 88, 44, t.AC, t.OA);
  addMeta(b, ctx, photo ? WHITE : t.TX);
  return { version: 1, ...canvasProp(input), background: { zoom: 1.25, focusX: 0.5, focusY: 0.9 }, elements: b.elements };
}
