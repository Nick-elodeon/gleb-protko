import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf } from '../geometry';
import { contrastRatio } from '../../carousel-theme';
import { addBody, addCta, canvasProp, addHeadline, addMeta, addPriceTag, addProductCard, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, ellipsize, stackAt, stackHeight, type Ctx, type DesignInput } from '../common';
import { INK, mix, WHITE } from '../theme';

const PAD_TOP = 54;

/** Dots, rings and diagonal bands: the art field of slides that have no photo. */
function artField(b: LayoutBuilder, ctx: Ctx, fieldHeight: number, fieldFill: string, panelFill: string, kind: 'full' | 'edges') {
  const { AC, SC, TX } = ctx.theme;
  const onField = contrastRatio(INK, fieldFill) >= contrastRatio(WHITE, fieldFill) ? INK : WHITE;
  const circleFill = contrastRatio(AC, fieldFill) >= 1.6 ? AC : TX;
  const mid = ctx.position === 'middle';
  b.rect('bg-field', 0, 0, SLIDE_WIDTH, fieldHeight, fieldFill);
  b.rect('deco-band-1', -240, fieldHeight * 0.52, 1600, 84, onField, { opacity: 0.07, rotate: { deg: -24, cx: 540, cy: fieldHeight * 0.52 + 42 } });
  b.rect('deco-band-2', -240, fieldHeight * 0.52 + 150, 1600, 28, onField, { opacity: 0.09, rotate: { deg: -24, cx: 540, cy: fieldHeight * 0.52 + 164 } });
  b.circle('deco-circle-1', 830, fieldHeight * 0.4, fieldHeight * (kind === 'full' ? 0.37 : 0.32), circleFill, mid ? 0.55 : 0.95);
  b.circle('deco-circle-2', 830, fieldHeight * 0.4, fieldHeight * (kind === 'full' ? 0.25 : 0.2), fieldFill, 1);
  if (kind === 'full' && !mid) {
    b.circle('deco-circle-3', 200, fieldHeight * 0.74, fieldHeight * 0.15, panelFill, 0.95);
    b.circle('deco-circle-4', 200, fieldHeight * 0.74, fieldHeight * 0.08, fieldFill, 1);
  }
  const spacing = 44;
  for (let row = 0; row < 3; row++) for (let col = 0; col < 5; col++) b.circle(`deco-dot-${row * 5 + col + 1}`, 100 + col * spacing, fieldHeight * 0.14 + row * spacing, 5, onField, 0.4);
  void SC;
}

export function buildSplitPanel(input: DesignInput): SlideLayout {
  const G = geoOf(input.format), BOTTOM = G.by(1150), SLIDE_HEIGHT = G.height;
  const ctx = makeContext(input, { head: 'Montserrat, sans-serif', body: 'Montserrat, sans-serif' }, true);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const onAccent = position !== 'middle';
  const panelFill = onAccent ? t.ACD : t.BG;
  const sameSecondary = t.SC.toLowerCase() === t.AC.toLowerCase();
  const seamFill = sameSecondary ? t.TX : t.SC;
  const tabFill = sameSecondary ? t.TX : t.SC;
  const tabInk = sameSecondary ? t.INV : t.SCT;
  const headFill = onAccent ? t.OA : t.TX;
  const bodyFill = onAccent ? t.OA : t.BD;
  const accentFill = onAccent ? (contrastRatio(t.SC, panelFill) >= 3 ? t.SC : t.OA) : t.AT;
  const minPt = G.pick(kind === 'C' ? 650 : 640, kind === 'C' ? 400 : 380, G.sy(kind === 'C' ? 650 : 640));
  const ctaHeight = ctx.cta ? 84 : 0;
  const ctaGap = 40;

  const headSize = position === 'cover' ? (kind === 'S' ? 112 : 92) : kind === 'S' ? 92 : 84;
  const fit = fitStack(ctx.fonts,
    { text: ctx.caps ? input.headline.toUpperCase() : input.headline, family: ctx.head, weight: 700, from: headSize, to: 52, step: 4, lh: 1.06, ls: -1, wrap: 912, maxLines: 3 },
    { text: input.body, family: ctx.body, weight: 400, from: kind === 'C' ? 30 : 34, to: 28, step: 2, lh: 1.38, ls: 0, wrap: 880, maxLines: 3 },
    (head, body) => BOTTOM - PAD_TOP - stackHeight(head, body, { bodyGap: 18, ctaHeight, ctaGap }) >= minPt);
  const height = stackHeight(fit.head, fit.body, { bodyGap: 18, ctaHeight, ctaGap });
  const pt = Math.min(G.my(900), BOTTOM - PAD_TOP - height);
  const slack = BOTTOM - (pt + PAD_TOP + height);
  const top = pt + PAD_TOP + Math.round(slack / 2);
  const stack = stackAt(top, fit.head, fit.body, { bodyGap: 18, ctaHeight, ctaGap });

  if (kind !== 'P') b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
  if (kind !== 'P') {
    const fieldFill = position === 'middle' ? mix(t.BG, t.TX, 0.09) : sameSecondary ? mix(t.BG, t.AC, 0.35) : t.SC;
    artField(b, ctx, pt - 16, fieldFill, panelFill, kind === 'C' ? 'edges' : 'full');
    if (kind === 'S' && position === 'middle') {
      const label = String(input.index).padStart(2, '0');
      b.text('deco-number', label, 78, pt - 78, { size: 280, weight: 700, fill: contrastRatio(INK, fieldFill) >= contrastRatio(WHITE, fieldFill) ? INK : WHITE, family: ctx.head, ls: -8, opacity: 0.18 });
    }
  }
  if (kind === 'C') {
    const cardY = G.ty(84);
    b.rect('deco-card-shadow', 84, cardY + 14, 912, pt - 60 - 28 - cardY, INK, { rx: 28, opacity: 0.2 });
    addProductCard(b, ctx, { x: 84, y: cardY, width: 912, height: pt - 60 - 28 - cardY, rx: 28 });
  }
  if (kind === 'P') {
    b.gradient('bg-grad', 0, 0, SLIDE_WIDTH, 260, '#071018', 0.45, 0, 'down');
    addPriceTag(b, ctx, pt - 60 - 14 - 112);
  }
  b.rect('panel-main', 0, pt, SLIDE_WIDTH, SLIDE_HEIGHT - pt, panelFill);
  b.rect('rule-seam', 0, pt - 16, SLIDE_WIDTH, 16, seamFill);
  const tabMeasure = measureOf(ctx.fonts, ctx.head, 700, 24, 3);
  const tabText = ellipsize(kickerText(ctx), 460, tabMeasure);
  const tabWidth = Math.min(560, Math.round(tabMeasure(tabText)) + 52);
  b.rect('deco-tab', 84, pt - 60, tabWidth, 44, tabFill);
  b.text('brand-name', tabText, 84 + 26, pt - 29, { size: 24, weight: 700, fill: tabInk, family: ctx.head, ls: 3, wrap: 480, maxLines: 1 });

  addHeadline(b, ctx, fit.head, stack.firstHead, { fill: headFill, wrap: 912, accentFill, maxLines: 3 });
  if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { fill: bodyFill, wrap: 880, maxLines: 3 });
  if (ctx.cta && stack.ctaTop !== undefined) {
    addCta(b, ctx, 84, stack.ctaTop, { height: ctaHeight, size: 32, ls: 2, radius: 0, fill: onAccent ? t.OA : t.AC, label: onAccent ? (contrastRatio(panelFill, t.OA) >= 3 ? panelFill : t.TX) : t.OA, pad: 120 });
  }
  addMeta(b, ctx, onAccent ? t.OA : t.TX);
  return { version: 1, ...canvasProp(input), background: { zoom: 1.35, focusX: 0.5, focusY: 0.22 }, elements: b.elements };
}
