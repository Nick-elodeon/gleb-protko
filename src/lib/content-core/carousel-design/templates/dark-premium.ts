import { SLIDE_WIDTH, type SlideLayout } from '../../carousel-layout';
import { geoOf, type Geo } from '../geometry';
import { relativeLuminance } from '../../carousel-theme';
import { accentOver, canvasProp, addBody, addHeadline, addMeta, addPriceTag, ellipsize, fitStack, kickerText, LayoutBuilder, makeContext, measureOf, stackAt, stackHeight, type Ctx, type DesignInput, type Fitted } from '../common';
import { DARK, themeFor, WHITE, type DesignTheme } from '../theme';

const CX = 540;

/** Premium noir always lives on a dark surface: a light kit keeps its accent colours on deep black instead. */
function noir(ctx: Ctx): DesignTheme {
  const t = ctx.theme;
  if (t.tone === 'dark') return t;
  const accents = [t.AC, t.SC].filter(color => relativeLuminance(color) < 0.75);
  return themeFor(['#0E1013', ...(accents.length ? accents : ['#D4AF37'])], 'dark');
}

function brackets(b: LayoutBuilder, fill: string, G: Geo) {
  const arm = 90, w = 2, top = G.ft(60), bottom = G.fb(1288);
  b.rect('rule-tl-h', 60, top, arm, w, fill); b.rect('rule-tl-v', 60, top, w, arm, fill);
  b.rect('rule-tr-h', 930, top, arm, w, fill); b.rect('rule-tr-v', 1018, top, w, arm, fill);
  b.rect('rule-bl-h', 60, bottom, arm, w, fill); b.rect('rule-bl-v', 60, bottom - 88, w, arm, fill);
  b.rect('rule-br-h', 930, bottom, arm, w, fill); b.rect('rule-br-v', 1018, bottom - 88, w, arm, fill);
}

/** Two thin lines with a small diamond between them. */
function ornament(b: LayoutBuilder, id: string, y: number, fill: string) {
  b.rect(`${id}-a`, 400, y, 110, 1.5, fill);
  b.rect(`${id}-b`, 570, y, 110, 1.5, fill);
  b.rect(`${id}-d`, CX - 6, y - 5.25, 12, 12, fill, { rotate: { deg: 45, cx: CX, cy: y + 0.75 } });
}

export function buildDarkPremium(input: DesignInput): SlideLayout {
  const G = geoOf(input.format);
  const BOTTOM = G.by(1150), SLIDE_HEIGHT = G.height;
  const ctx = makeContext(input, { head: 'Playfair Display, serif', body: 'Inter, sans-serif' }, false);
  ctx.theme = noir(ctx);
  const { theme: t, kind, position } = ctx;
  const b = new LayoutBuilder();
  const photo = kind === 'P', product = kind === 'C';
  const headText = ctx.caps ? input.headline.toUpperCase() : input.headline;
  const ctaH = ctx.cta ? 72 : 0;
  const options = { bodyGap: photo || product ? 34 : 54, ctaHeight: ctaH, ctaGap: 48 };
  const cover = position === 'cover';
  const wrap = photo ? 840 : product ? 780 : 800;
  const headRange = photo ? { from: 64, to: 44, lines: 4 } : product ? { from: 60, to: 44, lines: 3 } : { from: cover ? 104 : 88, to: 52, lines: 4 };
  const bodyRange = photo ? { from: 28, to: 26, lines: 3 } : product ? { from: 28, to: 26, lines: 3 } : { from: 32, to: 26, lines: 4 };
  const kickerH = photo || product ? 52 : 150;
  const fit = fitStack(ctx.fonts,
    { text: headText, family: ctx.head, weight: 700, from: headRange.from, to: headRange.to, step: 4, lh: 1.12, ls: -0.5, wrap, maxLines: headRange.lines },
    { text: input.body, family: ctx.body, weight: 400, from: bodyRange.from, to: bodyRange.to, step: 2, lh: 1.5, ls: 0, wrap: photo || product ? 760 : 680, maxLines: bodyRange.lines },
    (head: Fitted, body: Fitted | undefined) => {
      const h = kickerH + stackHeight(head, body, options);
      return photo ? h <= 720 : product ? BOTTOM - h - 60 - G.ty(150) >= G.pick(520, 280, G.sy(520)) : h <= G.pick(960, 800, G.sy(960));
    });
  const stackH = kickerH + stackHeight(fit.head, fit.body, options);

  let blockTop: number;
  if (photo) {
    blockTop = BOTTOM - stackH;
    b.gradient('bg-veil', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, DARK, 0.4, 0.4, 'down');
    b.gradient('bg-fade', 0, blockTop - 380, SLIDE_WIDTH, 340, DARK, 0, 0.86, 'down');
    b.rect('bg-scrim', 0, blockTop - 40, SLIDE_WIDTH, SLIDE_HEIGHT - blockTop + 40, DARK, { opacity: 0.86 });
    addPriceTag(b, ctx, blockTop - 140 - 112);
    [['rule-f-t', 36, G.ft(36), 1008, 2], ['rule-f-b', 36, G.fb(1312), 1008, 2], ['rule-f-l', 36, G.ft(36), 2, G.fb(1314) - G.ft(36)], ['rule-f-r', 1042, G.ft(36), 2, G.fb(1314) - G.ft(36)]].forEach(([id, x, y, w, h]) => b.rect(id as string, x as number, y as number, w as number, h as number, t.AC, { opacity: 0.7 }));
  } else if (product) {
    blockTop = BOTTOM - stackH;
    const panelTop = G.ty(150), panelH = blockTop - 60 - panelTop, pH = panelH - 28;
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
    b.orb('orb-1', 540, G.my(500), 640, t.AC, 0.13);
    brackets(b, t.AC, G);
    b.rect('panel-card', 120, panelTop, 840, panelH, '#181B20');
    b.push({ id: 'product-card', kind: 'product', x: 134, y: panelTop + 14, width: 812, height: pH, fill: '#F4F2EE', padding: 52, ...(input.product?.title || input.product?.price ? { infoHeight: 104 } : {}) });
    const title = input.product?.title?.trim(), price = input.product?.price?.trim();
    if (title) b.text('product-title', ellipsize(title, price ? 540 : 700, measureOf(ctx.fonts, ctx.body, 700, 30, 0)), 174, panelTop + 14 + pH - 42, { size: 30, weight: 700, fill: '#111111', family: ctx.body, wrap: price ? 560 : 720, maxLines: 1 });
    if (price) b.text('product-price', price, 906, panelTop + 14 + pH - 40, { size: 44, weight: 700, fill: '#111111', family: ctx.head, anchor: 'end', maxLines: 1 });
    [['rule-c-t', 146, panelTop + 26, 788, 1.5], ['rule-c-b', 146, panelTop + 14 + pH - 13.5, 788, 1.5], ['rule-c-l', 146, panelTop + 26, 1.5, pH - 24], ['rule-c-r', 932.5, panelTop + 26, 1.5, pH - 24]].forEach(([id, x, y, w, h]) => b.rect(id as string, x as number, y as number, w as number, h as number, '#B8962E', { opacity: 0.8 }));
  } else {
    blockTop = G.ty(150) + Math.round((G.pick(1020, 840, G.sy(1020)) - stackH) / 2);
    b.rect('base', 0, 0, SLIDE_WIDTH, SLIDE_HEIGHT, t.BG);
    b.orb('orb-1', 540, G.my(470), 700, t.AC, 0.12);
    brackets(b, t.AC, G);
  }
  if (!photo && !product) void 0;
  const kickerY = photo || product ? blockTop + 16 : blockTop + 26;
  const kickerFill = accentOver(b, t.ACI, { x: 300, y: kickerY - 24, width: 480, height: 30 }, 4.8);
  b.text('brand-name', ellipsize(kickerText(ctx), 640, measureOf(ctx.fonts, ctx.head, 700, 24, 10)), CX + 5, kickerY, { size: 24, weight: 700, fill: kickerFill, family: ctx.head, ls: 10, anchor: 'middle', wrap: 700, maxLines: 1 });
  if (!photo && !product) ornament(b, 'rule-m', kickerY + 38, t.AC);
  const stack = stackAt(blockTop + kickerH, fit.head, fit.body, options);
  addHeadline(b, ctx, fit.head, stack.firstHead, { x: CX, anchor: 'middle', fill: t.TX, wrap, ls: -0.5, maxLines: headRange.lines, accentFill: accentOver(b, t.AT === t.TX ? t.ACI : t.AT, { x: CX - wrap / 2, y: stack.firstHead - fit.head.size, width: wrap, height: stack.lastHead - stack.firstHead + fit.head.size }, 4.6) });
  if (!photo && !product) ornament(b, 'rule-m2', stack.lastHead + Math.round(fit.head.size * 0.2) + 30, t.AC);
  if (fit.body && stack.bodyFirst !== undefined) addBody(b, ctx, fit.body, stack.bodyFirst, { x: CX, anchor: 'middle', fill: t.BD, wrap: photo || product ? 760 : 680, maxLines: bodyRange.lines });
  if (ctx.cta && stack.ctaTop !== undefined) {
    const label = ctx.cta;
    const width = Math.min(760, Math.max(280, Math.round(measureOf(ctx.fonts, ctx.head, 700, 26, 6)(label)) + 96));
    b.rect('cta-button', CX - width / 2, stack.ctaTop, width, 72, t.AC);
    b.rect('deco-cta-in', CX - width / 2 + 4, stack.ctaTop + 4, width - 8, 64, t.BG);
    b.text('cta-label', label, CX + 3, stack.ctaTop + 46, { size: 26, weight: 700, fill: t.ACI, family: ctx.head, ls: 6, anchor: 'middle', wrap: 900, maxLines: 1 });
  }
  // The meta row: centred like the rest of the stack.
  addMeta(b, ctx, photo ? WHITE : t.TX);
  void SLIDE_WIDTH;
  return { version: 1, ...canvasProp(input), background: { zoom: 1.1, focusX: 0.5, focusY: 0.4 }, elements: b.elements };
}
