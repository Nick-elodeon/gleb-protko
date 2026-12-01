import { approximateTextWidth, wrapLines, type DefaultLayoutInput, type FontResolver, type LayoutElement, type QaRole } from '../carousel-layout';
import { bundledFont, primaryFamily, uploadedFontAssetId } from '../carousel-fonts';
import { contrastRatio } from '../carousel-theme';
import type { ResolvedDesign, SlideKind, SlidePosition } from './ids';
import { backdropAt, PHOTO_STAND_INS } from './contrast';
import { geoOf } from './geometry';
import { DARK, INK, WHITE, lift, themeFor, type DesignTheme } from './theme';

export type DesignInput = DefaultLayoutInput & { design?: ResolvedDesign };

/** The `canvas` of a layout for its format: absent for 4:5, so that a 4:5 layout stays as it always was. */
export function canvasProp(input: { format?: DefaultLayoutInput['format'] }): { canvas?: { width: 1080; height: 1080 | 1920 } } {
  const height = geoOf(input.format).height;
  return height === 1350 ? {} : { canvas: { width: 1080, height: height as 1080 | 1920 } };
}

export const COPY_OVERFLOW = 'CAROUSEL_RENDER_COPY_OVERFLOW';
export const W = 1080;
export const H = 1350;
/** Text may never go below this baseline-bottom (the meta row lives under it). */
export const TEXT_BOTTOM = 1170;
export const META_Y = 1246;
export const MARGIN = 84;
export const CONTENT_W = 912;

export type Ctx = {
  input: DesignInput;
  theme: DesignTheme;
  kind: SlideKind;
  /** Visual position: a single slide counts as a cover. */
  position: SlidePosition;
  /** True on the last slide: the contact line replaces the counter. */
  last: boolean;
  head: string;
  body: string;
  caps: boolean;
  cta: string | undefined;
  contact: string;
  fonts: FontResolver | undefined;
};

export function slideKind(input: DefaultLayoutInput): SlideKind {
  if (input.strategy === 'catalog-image' && input.hasBackgroundImage) return 'C';
  if (input.strategy === 'typographic' || !input.hasBackgroundImage) return 'S';
  return 'P';
}

export function slidePosition(input: DefaultLayoutInput): SlidePosition {
  if (input.index === 0) return 'cover';
  return input.index === input.total - 1 ? 'closing' : 'middle';
}


/** The brand's own distinctive font wins; otherwise the template's family (only bundled families are ever used). */
function pickFamily(brandFont: string | undefined, templateFamily: string, fonts: FontResolver | undefined, weight: number) {
  const name = primaryFamily(brandFont)?.toLowerCase();
  // GP: the brand kit is the source of fonts — any bundled family or the brand's own uploaded font wins over the template's.
  const distinctive = Boolean(brandFont && name && (uploadedFontAssetId(brandFont) || bundledFont(brandFont)));
  return distinctive && (!fonts || fonts(brandFont, weight)) ? `${brandFont}, sans-serif` : templateFamily;
}

export function makeContext(input: DesignInput, families: { head: string; body: string }, capsDefault: boolean): Ctx {
  const theme = themeFor(input.colors, input.themeTone, input.design && 'palette' in input.design ? input.design.palette : undefined);
  const last = input.index === input.total - 1;
  const contact = last ? [input.site?.trim().toUpperCase(), input.address?.trim()].filter(Boolean).join('  ·  ') : '';
  return {
    input, theme, kind: slideKind(input), position: input.total === 1 ? 'cover' : slidePosition(input), last,
    head: pickFamily(input.headingFont, families.head, input.fonts, 700),
    body: pickFamily(input.bodyFont, families.body, input.fonts, 400),
    caps: input.caps ?? capsDefault,
    cta: input.cta?.trim() ? input.cta.trim().toUpperCase() : undefined,
    contact, fonts: input.fonts,
  };
}

/** Width of a text in a family at a size, with the same measure the renderer uses. */
export function measureOf(fonts: FontResolver | undefined, family: string | undefined, weight: number, size: number, ls: number) {
  const font = fonts?.(family, weight);
  // Without a font the renderer (textSvg), the contrast gate and the layout QA all use approximateTextWidth alone: so does the template.
  return font ? (value: string) => font.measure(value, size, ls) : (value: string) => approximateTextWidth(value, size);
}

export function ellipsize(text: string, width: number, measure: (value: string) => number) {
  if (measure(text) <= width) return text;
  let cut = text;
  while (cut.length > 1 && measure(`${cut}…`) > width) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

export type Fitted = { size: number; lh: number; lines: string[] };
export type FitSpec = { text: string; family: string; weight: number; from: number; to: number; step: number; lh: number; ls: number; wrap: number; maxLines: number };

function sizesOf(spec: FitSpec) {
  const sizes: number[] = [];
  for (let size = spec.from; size >= spec.to; size -= spec.step) sizes.push(size);
  return sizes;
}

function fitOne(fonts: FontResolver | undefined, spec: FitSpec, size: number): Fitted | undefined {
  try {
    const lines = wrapLines(spec.text, size, spec.wrap, measureOf(fonts, spec.family, spec.weight, size, spec.ls));
    if (lines.length > spec.maxLines) return undefined;
    return { size, lh: Math.round(size * spec.lh), lines: lines.length ? lines : [''] };
  } catch { return undefined; }
}

/**
 * Picks headline and body sizes: the first pair (biggest first, shrunk together) for which `accept` holds.
 * Throws the shared overflow error when nothing fits; the dispatcher then falls back to the classic layout.
 */
export function fitStack(fonts: FontResolver | undefined, head: FitSpec, body: FitSpec | undefined, accept: (head: Fitted, body: Fitted | undefined) => boolean = () => true) {
  const heads = sizesOf(head).map(size => fitOne(fonts, head, size));
  const hasBody = Boolean(body && body.text.trim());
  const bodies = body && hasBody ? sizesOf(body).map(size => fitOne(fonts, body, size)) : [undefined];
  const pairs: Array<[number, number]> = [];
  heads.forEach((_, hi) => bodies.forEach((__, bi) => pairs.push([hi, bi])));
  pairs.sort((a, b) => (a[0] + a[1]) - (b[0] + b[1]) || a[0] - b[0]);
  for (const [hi, bi] of pairs) {
    const h = heads[hi], b = bodies[bi];
    if (!h || (hasBody && !b)) continue;
    if (accept(h, b)) return { head: h, body: b };
  }
  throw new Error(COPY_OVERFLOW);
}

export const capHeight = (size: number) => Math.round(size * 0.72);

type StackOptions = { bodyGap?: number; ctaHeight?: number; ctaGap?: number };

/** Vertical rhythm of a headline + body (+ CTA) stack whose cap-top is `top`. */
export function stackAt(top: number, head: Fitted, body: Fitted | undefined, options: StackOptions = {}) {
  const firstHead = top + capHeight(head.size);
  const lastHead = firstHead + (head.lines.length - 1) * head.lh;
  const bodyFirst = body ? lastHead + Math.round(head.size * 0.2) + capHeight(body.size) + (options.bodyGap ?? 30) : undefined;
  const lastBody = body && bodyFirst !== undefined ? bodyFirst + (body.lines.length - 1) * body.lh : undefined;
  const textBottom = (lastBody ?? lastHead) + Math.round((body ? body.size : head.size) * 0.28);
  const ctaTop = options.ctaHeight ? textBottom + (options.ctaGap ?? 36) : undefined;
  const bottom = ctaTop !== undefined ? ctaTop + options.ctaHeight! : textBottom;
  return { firstHead, lastHead, bodyFirst, lastBody, textBottom, ctaTop, bottom };
}

export const stackHeight = (head: Fitted, body: Fitted | undefined, options: StackOptions = {}) => stackAt(0, head, body, options).bottom;

type Rotate = { deg: number; cx: number; cy: number };
type TextOptions = {
  size: number; weight?: number; fill: string; family?: string; ls?: number; anchor?: 'start' | 'middle' | 'end'; wrap?: number; maxLines?: number; lh?: number;
  opacity?: number; accentWords?: string[]; accentFill?: string; rotate?: Rotate; hidden?: boolean; qa?: QaRole;
};

const round = (value: number) => Math.round(value * 10) / 10;

/** Small element collector with rounding, so templates read like a drawing list. */
export class LayoutBuilder {
  readonly elements: LayoutElement[] = [];
  rect(id: string, x: number, y: number, width: number, height: number, fill: string, options: { rx?: number; opacity?: number; rotate?: Rotate; hidden?: boolean; qa?: QaRole } = {}) {
    this.elements.push({ id, kind: 'rect', x: round(x), y: round(y), width: round(Math.max(0, width)), height: round(Math.max(0, height)), fill, ...(options.rx ? { rx: options.rx } : {}), ...(options.opacity !== undefined ? { opacity: options.opacity } : {}), ...(options.rotate ? { rotate: options.rotate } : {}), ...(options.hidden ? { hidden: true } : {}), ...(options.qa ? { qa: options.qa } : {}) });
  }
  circle(id: string, cx: number, cy: number, r: number, fill: string, opacity?: number, qa?: QaRole) {
    this.elements.push({ id, kind: 'circle', cx: round(cx), cy: round(cy), r: round(r), fill, ...(opacity !== undefined ? { opacity } : {}), ...(qa ? { qa } : {}) });
  }
  gradient(id: string, x: number, y: number, width: number, height: number, fill: string, from: number, to: number, direction: 'down' | 'up' | 'left' | 'right' | 'radial') {
    this.elements.push({ id, kind: 'gradient', x: round(x), y: round(y), width: round(width), height: round(height), fill, from, to, direction });
  }
  text(id: string, text: string, x: number, y: number, o: TextOptions) {
    this.elements.push({
      id, kind: 'text', text, x: round(x), y: round(y), fontSize: o.size, weight: o.weight ?? 700, fill: o.fill,
      ...(o.lh ? { lineHeight: o.lh } : {}), ...(o.opacity !== undefined ? { opacity: o.opacity } : {}), ...(o.ls !== undefined ? { letterSpacing: o.ls } : {}),
      ...(o.anchor ? { anchor: o.anchor } : {}), ...(o.wrap ? { wrapWidth: o.wrap } : {}), ...(o.maxLines ? { maxLines: o.maxLines } : {}),
      ...(o.family ? { fontFamily: o.family } : {}),
      ...(o.accentWords?.length && o.accentFill && o.accentFill !== o.fill ? { accentWords: o.accentWords, accentFill: o.accentFill } : {}),
      ...(o.rotate ? { rotate: o.rotate } : {}), ...(o.hidden ? { hidden: true } : {}), ...(o.qa ? { qa: o.qa } : {}),
    });
  }
  push(...items: LayoutElement[]) { this.elements.push(...items); }
  /** A soft glow: one radial gradient (`peak` opacity at the centre, nothing at the edge), so there are no rings. Named `orb-N` (hidden when a photo replaces the surface). */
  orb(name: string, cx: number, cy: number, r: number, fill: string, peak: number, _layers?: number) {
    this.gradient(name, cx - r, cy - r, r * 2, r * 2, fill, Math.min(1, peak), 0, 'radial');
  }
}

/**
 * The accent colour (kept as close to the wanted one as possible) that still reads over everything already drawn
 * under `box`: sampled on a grid over each photo stand-in, lightened or darkened only when needed.
 */
export function accentOver(b: LayoutBuilder, wanted: string, box: { x: number; y: number; width: number; height: number }, minimum = 3.4, photos: readonly string[] = PHOTO_STAND_INS) {
  const layout = { version: 1 as const, background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements: b.elements };
  let color = wanted;
  for (const photo of photos) for (let row = 0; row <= 3; row++) for (let col = 0; col <= 5; col++) {
    const backdrop = backdropAt(layout, b.elements.length, { x: box.x + (box.width * col) / 5, y: box.y + (box.height * row) / 3 }, photo);
    color = lift(color, backdrop, minimum);
  }
  return color;
}

/** Headline element from a fitted headline. */
export function addHeadline(b: LayoutBuilder, ctx: Ctx, fit: Fitted, y: number, o: { x?: number; fill: string; anchor?: 'start' | 'middle' | 'end'; wrap: number; ls?: number; accentFill?: string; maxLines?: number }) {
  b.text('headline', ctx.caps ? ctx.input.headline.toUpperCase() : ctx.input.headline, o.x ?? MARGIN, y, {
    size: fit.size, lh: fit.lh, weight: 700, fill: o.fill, family: ctx.head, ls: o.ls ?? -1, anchor: o.anchor, wrap: o.wrap, maxLines: o.maxLines ?? 4, qa: 'text-headline',
    accentWords: ctx.input.accentWords, accentFill: o.accentFill,
  });
}

export function addBody(b: LayoutBuilder, ctx: Ctx, fit: Fitted, y: number, o: { x?: number; fill: string; anchor?: 'start' | 'middle' | 'end'; wrap: number; maxLines?: number; ls?: number; opacity?: number }) {
  b.text('body', ctx.input.body, o.x ?? MARGIN, y, { size: fit.size, lh: fit.lh, weight: 400, fill: o.fill, family: ctx.body, ls: o.ls ?? 0, anchor: o.anchor, wrap: o.wrap, maxLines: o.maxLines ?? 5, opacity: o.opacity, qa: 'text-body' });
}

export function kickerText(ctx: Ctx) {
  return (ctx.input.kicker?.trim() || ctx.input.brandName).toUpperCase();
}

export function addKicker(b: LayoutBuilder, ctx: Ctx, x: number, y: number, o: { size?: number; ls?: number; fill: string; anchor?: 'start' | 'middle' | 'end'; wrap?: number; opacity?: number; text?: string }) {
  b.text('brand-name', o.text ?? kickerText(ctx), x, y, { size: o.size ?? 24, weight: 700, fill: o.fill, family: ctx.head, ls: o.ls ?? 3, anchor: o.anchor, wrap: o.wrap ?? 800, maxLines: 1, opacity: o.opacity });
}

/** Label width for a CTA text at a size and letter spacing. */
export function labelWidth(ctx: Ctx, text: string, size: number, ls: number) {
  return measureOf(ctx.fonts, ctx.head, 700, size, ls)(text);
}

/** Pill or block button with its label; returns its size. */
export function addCta(b: LayoutBuilder, ctx: Ctx, x: number, top: number, o: { height: number; size: number; ls: number; fill: string; label: string; radius?: number; pad?: number; maxWidth?: number; min?: number }) {
  const text = ctx.cta!;
  const width = Math.min(o.maxWidth ?? CONTENT_W, Math.max(o.min ?? 220, Math.round(labelWidth(ctx, text, o.size, o.ls)) + (o.pad ?? 88)));
  b.rect('cta-button', x, top, width, o.height, o.fill, { rx: o.radius ?? Math.round(o.height / 2), qa: 'obstacle' });
  b.text('cta-label', text, x + Math.round(width / 2), top + Math.round(o.height / 2 + o.size * 0.36), { size: o.size, weight: 700, fill: o.label, family: ctx.head, ls: o.ls, anchor: 'middle', wrap: 900, maxLines: 1, qa: 'text-label' });
  return { width, height: o.height };
}

/** Footer row shared by every template; `ink` is chosen for the surface behind y≈1246. */
export function addMeta(b: LayoutBuilder, ctx: Ctx, ink: string) {
  const input = ctx.input;
  const contact = ctx.contact;
  const META_Y = geoOf(input.format).by(1246);
  b.text('counter', `${String(input.index + 1).padStart(2, '0')} / ${String(input.total).padStart(2, '0')}`, MARGIN, META_Y, { size: 28, weight: 700, fill: ink, ls: 1, family: 'Arial,sans-serif', opacity: 0.8, ...(contact ? { hidden: true } : {}) });
  if (contact) {
    const measure = measureOf(ctx.fonts, 'Arial,sans-serif', 700, 26, 0);
    b.text('brand-address', ellipsize(contact, input.logoAssetId ? 560 : 600, measure), MARGIN, META_Y, { size: 26, weight: 700, fill: ink, family: 'Arial,sans-serif', wrap: 620, maxLines: 1, opacity: 0.9 });
  }
  b.text('brand-footer', input.brandName, 996, META_Y, { size: 26, weight: 700, fill: ink, anchor: 'end', family: 'Arial,sans-serif', opacity: 0.92, ...(input.logoAssetId ? { hidden: true } : {}) });
  if (input.logoAssetId) b.push({ id: 'logo', kind: 'logo', assetId: input.logoAssetId, x: 676, y: META_Y - 32, width: 320, height: 46, align: 'end' });
}

/** A round "next" arrow: the cover's invitation to swipe. */
export function addSwipeCue(b: LayoutBuilder, cx: number, cy: number, r: number, fill: string, ink: string) {
  const k = r / 44;
  const tip = { x: cx + 16 * k, y: cy };
  b.circle('deco-next', cx, cy, r, fill, undefined, 'obstacle');
  b.rect('deco-next-a', cx - 18 * k, cy - 3.5 * k, 34 * k, 7 * k, ink, { rx: 3.5 * k, qa: 'obstacle' });
  const arm = (id: string, sign: 1 | -1) => {
    const mx = tip.x - 7.07 * k, my = tip.y + sign * 7.07 * k, w = 27 * k;
    b.rect(id, mx - w / 2, my - 3.5 * k, w, 7 * k, ink, { rx: 3.5 * k, rotate: { deg: -sign * 45, cx: mx, cy: my }, qa: 'obstacle' });
  };
  arm('deco-next-b', -1);
  arm('deco-next-c', 1);
}

/** Product name + verified price on a dark plate over a photo (same idea as the classic price tag). */
export function addPriceTag(b: LayoutBuilder, ctx: Ctx, tagTop: number, box: { x: number; width: number } = { x: MARGIN, width: CONTENT_W }) {
  const title = ctx.input.product?.title?.trim(), price = ctx.input.product?.price?.trim();
  if (!(title || price) || tagTop < geoOf(ctx.input.format).ty(120)) return false;
  const accent = lift(ctx.theme.AC, '#3A3C3E', 3.6);
  const titleWidth = box.width - 36 * 2 - (price ? 250 : 0);
  b.rect('price-tag', box.x, tagTop, box.width, 112, '#1E2022', { rx: 28, opacity: 0.92 });
  if (title) b.text('price-tag-title', ellipsize(title, titleWidth, measureOf(ctx.fonts, ctx.body, 700, 30, 0)), box.x + 36, tagTop + 68, { size: 30, weight: 700, fill: WHITE, family: ctx.body, wrap: titleWidth + 20, maxLines: 1 });
  if (price) b.text('price-tag-price', price, box.x + box.width - 36, tagTop + 72, { size: 44, weight: 700, fill: accent, anchor: 'end', family: ctx.head, maxLines: 1 });
  return true;
}

/** The slide's own product picture whole inside a card, with its verified title and price under it. */
export function addProductCard(b: LayoutBuilder, ctx: Ctx, box: { x: number; y: number; width: number; height: number; rx: number; fill?: string; pad?: number }) {
  const title = ctx.input.product?.title?.trim(), price = ctx.input.product?.price?.trim();
  const info = title || price ? 104 : 0;
  const fill = box.fill ?? WHITE;
  b.push({ id: 'product-card', kind: 'product', x: box.x, y: box.y, width: box.width, height: box.height, rx: box.rx, fill, padding: box.pad ?? 36, ...(info ? { infoHeight: info } : {}) });
  const lineY = box.y + box.height - 42;
  const right = box.x + box.width - 40;
  const priceFill = contrastRatio(ctx.theme.AC, fill) >= 3 ? ctx.theme.AC : INK;
  if (title) b.text('product-title', ellipsize(title, price ? 560 : 800, measureOf(ctx.fonts, ctx.body, 700, 30, 0)), box.x + 40, lineY, { size: 30, weight: 700, fill: INK, family: ctx.body, wrap: price ? 580 : 800, maxLines: 1 });
  if (price) b.text('product-price', price, right, lineY + 2, { size: 44, weight: 700, fill: priceFill, anchor: 'end', family: ctx.head, maxLines: 1 });
}

export { DARK, INK, WHITE };
