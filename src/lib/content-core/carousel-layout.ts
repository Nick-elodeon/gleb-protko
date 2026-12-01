import { z } from 'zod';
import { resolveSlideTheme, contrastRatio, AA_LARGE, type ThemeTone } from './carousel-theme';
import { geoOf } from './carousel-design/geometry';
import { metricsFont } from './font-metrics';

/**
 * Serializable slide layout (P2.5-A). The same layout renders the browser preview
 * and the server export, so editing text or styling never needs a provider call.
 * Background pixels are stored separately; this document only describes overlays.
 */
export const SLIDE_WIDTH = 1080;
export const SLIDE_HEIGHT = 1350;
/** Canvas formats a slide can have. A layout without a `canvas` is the original 4:5 slide (1080×1350). */
export const CANVAS_FORMATS = { '4:5': { width: 1080, height: 1350 }, '1:1': { width: 1080, height: 1080 }, '9:16': { width: 1080, height: 1920 } } as const;
export type CanvasFormat = keyof typeof CANVAS_FORMATS;
export type CanvasSize = { width: number; height: number };
export const CANVAS_FORMAT_IDS = ['4:5', '1:1', '9:16'] as const;
/** The format a stored or requested value means: anything unknown or absent is the original 4:5 feed slide. */
export const parseCanvasFormat = (value: unknown): CanvasFormat => value === '1:1' || value === '9:16' ? value : '4:5';
export const canvasFormatOf = (size: CanvasSize): CanvasFormat | undefined => (Object.keys(CANVAS_FORMATS) as CanvasFormat[]).find(key => CANVAS_FORMATS[key].width === size.width && CANVAS_FORMATS[key].height === size.height);

const hex = z.string().regex(/^#[\da-f]{6}$/iu);
const unit = z.number().min(0).max(1);
const coord = z.number().min(-2000).max(4000);
const id = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/u);

/**
 * Layout QA role of an element (optional, never drawn). Templates mark what the layout checker must not guess:
 * copy (`text-headline`, `text-body`), things copy must keep clear of (`obstacle`, `text-label`, `text-meta`),
 * surfaces copy sits on (`container`) and pure decoration (`decor`). Absent means "infer from the element id".
 */
export const QA_ROLES = ['text-headline', 'text-body', 'text-label', 'text-meta', 'obstacle', 'decor', 'container'] as const;
export type QaRole = (typeof QA_ROLES)[number];
const base = { id, hidden: z.boolean().optional(), qa: z.enum(QA_ROLES).optional() };
/** Optional tilt of a rect or text around a point (degrees, clockwise), used by design templates for stickers. */
const rotation = z.object({ deg: z.number().min(-90).max(90), cx: coord, cy: coord }).strict();
/** Colour grades of the background photo. Applied where the photo is composited (server: sharp; editor: CSS filter), because blend modes only see the layout's own layers. */
export const PHOTO_GRADE_MODES = ['mono', 'duotone', 'warm', 'cool', 'high-key', 'faded', 'contrast'] as const;
export type PhotoGradeMode = (typeof PHOTO_GRADE_MODES)[number];

/** The CSS filter that approximates a photo grade in the browser editor (the server render is the reference). */
export function photoGradeCss(grade: PhotoGradeMode | undefined, tint?: string): string | undefined {
  switch (grade) {
    case 'mono': return 'grayscale(1) contrast(1.05)';
    case 'duotone': {
      const hue = tint && /^#[0-9a-fA-F]{6}$/u.test(tint) ? (() => { const [r, g, b] = [1, 3, 5].map(i => parseInt(tint.slice(i, i + 2), 16) / 255); const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min; if (!d) return 38; const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4; return ((h * 60) + 360) % 360; })() : 38;
      return `grayscale(1) sepia(0.85) hue-rotate(${Math.round(hue - 38)}deg) saturate(1.6)`;
    }
    case 'warm': return 'sepia(0.25) saturate(1.1)';
    case 'cool': return 'hue-rotate(12deg) saturate(0.95) brightness(1.02)';
    case 'high-key': return 'brightness(1.12) contrast(0.88) saturate(0.9)';
    case 'faded': return 'contrast(0.82) brightness(1.08) saturate(0.7)';
    case 'contrast': return 'contrast(1.22) saturate(1.08)';
    default: return undefined;
  }
}

/** CSS blend modes a shape may use over what is drawn under it (within the layout's own layers: they never see the photo). */
export const BLEND_MODES = ['multiply', 'screen', 'overlay', 'soft-light', 'hard-light', 'color', 'luminosity', 'saturation', 'hue', 'darken', 'lighten'] as const;
export type BlendMode = (typeof BLEND_MODES)[number];
const blend = z.enum(BLEND_MODES).optional();
/** Characters an SVG path may contain: commands, numbers and separators only (never markup). */
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,\s-]+$/u;
export const PATTERN_STYLES = ['dots', 'lines', 'grid', 'cross', 'checks', 'grain'] as const;
export type PatternStyle = (typeof PATTERN_STYLES)[number];
export const ACCENT_STYLES = ['color', 'highlight', 'underline', 'squiggle'] as const;
export type AccentStyle = (typeof ACCENT_STYLES)[number];
export const layoutElement = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('rect'), x: coord, y: coord, width: z.number().min(0).max(4000), height: z.number().min(0).max(4000), rx: z.number().min(0).max(2000).optional(), fill: hex, opacity: unit.optional(), rotate: rotation.optional(), blend }).strict(),
  z.object({ ...base, kind: z.literal('circle'), cx: coord, cy: coord, r: z.number().min(0).max(4000), fill: hex, opacity: unit.optional(), blend }).strict(),
  /**
   * A vector shape (blob, arch, star, wave, chevron, window frame). `d` is drawn in its own coordinates and moved by `x`/`y`;
   * `width`/`height` are its bounds (used by the editor and the layout QA). Filled, stroked or both; `fill2` + `angle` make a linear
   * gradient; `evenodd` cuts holes (a surface with a photo window).
   */
  z.object({
    ...base, kind: z.literal('path'), d: z.string().min(2).max(30000).regex(PATH_DATA), x: coord, y: coord,
    width: z.number().min(0).max(4000), height: z.number().min(0).max(4000),
    fill: hex.optional(), fill2: hex.optional(), angle: z.number().min(0).max(360).optional(),
    stroke: hex.optional(), strokeWidth: z.number().min(0).max(80).optional(), dash: z.array(z.number().min(0).max(200)).max(4).optional(),
    cap: z.enum(['butt', 'round', 'square']).optional(), evenodd: z.boolean().optional(), opacity: unit.optional(), rotate: rotation.optional(), blend,
  }).strict(),
  /** A repeating texture inside a box: dots, lines, grid, crosses, checks, or film grain. */
  z.object({
    ...base, kind: z.literal('pattern'), style: z.enum(PATTERN_STYLES), x: coord, y: coord, width: z.number().min(0).max(4000), height: z.number().min(0).max(4000),
    fill: hex, size: z.number().min(2).max(240), weight: z.number().min(0.5).max(60).optional(), angle: z.number().min(-90).max(90).optional(),
    seed: z.number().int().min(0).max(9999).optional(), rx: z.number().min(0).max(2000).optional(), opacity: unit.optional(), blend,
  }).strict(),
  z.object({ ...base, kind: z.literal('shade') }).strict(),
  /** Soft scrim or glow: one colour fading between two opacities along a direction (`from` at the start edge, `to` at the far edge). */
  z.object({ ...base, kind: z.literal('gradient'), x: coord, y: coord, width: z.number().min(0).max(4000), height: z.number().min(0).max(4000), fill: hex, from: unit, to: unit, direction: z.enum(['down', 'up', 'left', 'right', 'radial']), opacity: unit.optional(), blend }).strict(),
  /** Product card: the slide's own picture fitted whole inside a rounded card instead of filling the slide. */
  z.object({ ...base, kind: z.literal('product'), x: coord, y: coord, width: z.number().min(40).max(2000), height: z.number().min(40).max(2000), rx: z.number().min(0).max(400).optional(), fill: hex, padding: z.number().min(0).max(400).optional(), infoHeight: z.number().min(0).max(600).optional(), opacity: unit.optional() }).strict(),
  /** The brand's own logo (a private brand-asset image), fitted inside the box and left aligned. */
  z.object({ ...base, kind: z.literal('logo'), assetId: z.string().regex(/^[a-z0-9]{8,40}$/u), x: coord, y: coord, width: z.number().min(8).max(2000), height: z.number().min(8).max(2000), align: z.enum(['start', 'end']).optional(), opacity: unit.optional() }).strict(),
  /** A photo the person placed on the slide (collage cell or full-bleed). Cropped by `fit`, `zoom` and the focal point; the file is a private carousel upload. */
  z.object({
    ...base, kind: z.literal('image'), assetId: z.string().regex(/^[a-z0-9]{8,40}$/u),
    x: coord, y: coord, width: z.number().min(8).max(4000), height: z.number().min(8).max(4000),
    /** Size of the picture after its EXIF rotation, so the browser and the export crop identically. */
    naturalWidth: z.number().int().min(1).max(30000), naturalHeight: z.number().int().min(1).max(30000),
    fit: z.enum(['cover', 'contain']), zoom: z.number().min(1).max(4), focusX: unit, focusY: unit,
    rx: z.number().min(0).max(2000).optional(), opacity: unit.optional(), origin: z.literal('user').optional(),
  }).strict(),
  z.object({
    ...base, kind: z.literal('text'),
    text: z.string().max(1500), x: coord, y: coord,
    fontSize: z.number().min(8).max(600), lineHeight: z.number().min(8).max(400).optional(),
    weight: z.number().int().min(100).max(900), fill: hex, opacity: unit.optional(),
    letterSpacing: z.number().min(-40).max(40).optional(), anchor: z.enum(['start', 'middle', 'end']).optional(),
    wrapWidth: z.number().min(40).max(4000).optional(), maxLines: z.number().int().min(1).max(20).optional(),
    fontFamily: z.string().regex(/^[\w ,'-]{1,80}$/u).optional(),
    /** Words drawn in another colour (the headline highlight); matched case-insensitively, punctuation ignored. */
    accentWords: z.array(z.string().trim().min(1).max(60)).max(8).optional(), accentFill: hex.optional(),
    /** How accent words stand out: their colour (default), a marker block (`accentInk` is the word colour on it), an underline or a squiggle in `accentFill`. */
    accentStyle: z.enum(ACCENT_STYLES).optional(), accentInk: hex.optional(),
    /** Outline around the glyphs (`stroke`), or outline only when `hollow` (no fill). */
    stroke: hex.optional(), strokeWidth: z.number().min(0.5).max(40).optional(), hollow: z.boolean().optional(),
    rotate: rotation.optional(),
    /**
     * Measured with the real advance widths of the bundled font (`font-metrics.ts`) instead of the rough estimate: wrapping, anchors
     * and accent marks then match the glyphs. Set by the design engine on every text it fits; absent on older layouts (unchanged).
     */
    metrics: z.boolean().optional(),
  }).strict(),
]);
export type LayoutElement = z.infer<typeof layoutElement>;

const canvasSize = z.object({ width: z.literal(1080), height: z.union([z.literal(1350), z.literal(1080), z.literal(1920)]) }).strict();
export const slideLayout = z.object({
  version: z.literal(1),
  /** Absent means 1080×1350. */
  canvas: canvasSize.optional(),
  /** Crop of the background photo: zoom ≥1 and focus point (0..1). */
  background: z.object({ zoom: z.number().min(1).max(4), focusX: unit, focusY: unit, grade: z.enum(PHOTO_GRADE_MODES).optional(), gradeTint: z.string().regex(/^#[0-9a-fA-F]{6}$/u).optional() }).strict(),
  elements: z.array(layoutElement).max(90),
}).strict().superRefine((layout, context) => {
  const seen = new Set<string>();
  layout.elements.forEach((element, index) => {
    if (seen.has(element.id)) context.addIssue({ code: 'custom', path: ['elements', index, 'id'], message: 'Duplicate element id.' });
    seen.add(element.id);
  });
});
export type SlideLayout = z.infer<typeof slideLayout>;

/** The size of the slide this layout describes. */
export function canvasOf(layout: { canvas?: CanvasSize }): CanvasSize {
  return layout.canvas ? { width: layout.canvas.width, height: layout.canvas.height } : { width: SLIDE_WIDTH, height: SLIDE_HEIGHT };
}

/**
 * Where a photo is drawn inside its box, relative to the box's top-left corner (the drawn picture may be larger than the box and is clipped).
 * Shared by the browser preview and the server export so both crop the same pixels.
 */
export function imageCrop(natural: { width: number; height: number }, box: { width: number; height: number }, fit: 'cover' | 'contain', zoom: number, focusX: number, focusY: number) {
  const scale = fit === 'cover' ? Math.max(box.width / natural.width, box.height / natural.height) * zoom : Math.min(box.width / natural.width, box.height / natural.height);
  const width = natural.width * scale, height = natural.height * scale;
  const place = (room: number, focus: number) => fit === 'cover' ? room * focus : room / 2;
  return { x: place(box.width - width, focusX), y: place(box.height - height, focusY), width, height };
}

export const DEFAULT_FONT = 'Arial, sans-serif';
const TITLE_FONT_SIZE = 88;
const TITLE_LINE_HEIGHT = 94;
const BODY_FONT_SIZE = 36;
const BODY_LINE_HEIGHT = 48;
const MIN_TITLE_FONT_SIZE = 52;
const MIN_BODY_FONT_SIZE = 28;
const FOOTER_SAFE_TOP = 1170;
const ROLE_LABEL_Y = 650;

/** Short stable hash of a string (ids of paint servers, so identical servers in one page never clash with different ones). */
export function fnv(value: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

export function escapeXml(value: string) {
  return value.replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!);
}

export function safeColor(value: string | undefined, fallback: string) {
  return value && /^#[\da-f]{6}$/iu.test(value) ? value : fallback;
}

/** A font that can measure and outline text; the same file feeds the browser preview and the server export. */
export type GlyphFont = {
  measure(text: string, fontSize: number, letterSpacing: number): number;
  /** Glyph outlines; a measuring-only font (bundled metrics) has none and the text stays a <text> element. */
  path?(text: string, x: number, y: number, fontSize: number, letterSpacing: number): string;
};

/** The font a text element is measured with: the resolver's, else the bundled metrics when the element asks for them. */
export function textFontOf(element: { fontFamily?: string; weight: number; metrics?: boolean }, fonts?: FontResolver): GlyphFont | undefined {
  return fonts?.(element.fontFamily, element.weight) ?? (element.metrics ? metricsFont(element.fontFamily, element.weight) : undefined);
}
/** Resolves a CSS font-family list and weight to a loaded font, or undefined to keep a plain <text> element. */
/** Resolves a logo asset id to an image address: a data URI for the server export, a same-origin URL in the browser. */
export type ImageResolver = (assetId: string) => { href: string } | undefined;
/** Image key under which a resolver returns the slide's own background picture (used by product cards). */
export const SLIDE_PICTURE = 'slide-background';
/** True when the slide picture is shown inside a product card, so it must not also fill the slide. */
export function hasProductCard(layout: SlideLayout) {
  return layout.elements.some(element => element.kind === 'product' && !element.hidden);
}
export type FontResolver = (family: string | undefined, weight: number) => GlyphFont | undefined;

/** Width estimate used when no font is at hand (wrapping, lint). */
export function approximateTextWidth(value: string, fontSize: number) {
  return Array.from(value).reduce((sum, char) => sum + (/[MW@#%&]/u.test(char) ? 0.82 : /[il.,'!:;]/u.test(char) ? 0.28 : /[⺀-鿿]/u.test(char) ? 0.98 : 0.56), 0) * fontSize;
}

export function wrapLines(text: string, fontSize: number, width: number, measure?: (value: string) => number) {
  // A no-break space (U+00A0) keeps two words on one line: only the other kinds of white space are break opportunities.
  const words = text.trim().split(/[^\S\u00A0]+/u).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  const approximateWidth = measure ?? ((value: string) => approximateTextWidth(value, fontSize));
  for (const word of words) {
    if (approximateWidth(word) > width) throw new Error('CAROUSEL_RENDER_WORD_TOO_WIDE');
    const candidate = line ? `${line} ${word}` : word;
    if (line && approximateWidth(candidate) > width) { lines.push(line); line = word; }
    else line = candidate;
  }
  if (line) lines.push(line);
  return lines;
}

export type TextFitOptions = { headingFamily?: string; bodyFamily?: string; fonts?: FontResolver };

/**
 * Chooses the house text sizes. Copy that does not fit at the standard size is shrunk step by step
 * (headline 70→44, body 34→26) instead of failing; only copy that cannot fit even then is refused.
 */
export function carouselTextLayout(headline: string, body: string, options: TextFitOptions = {}) {
  const measure = (family: string | undefined, weight: number, size: number) => {
    const font = options.fonts?.(family, weight);
    return font ? (value: string) => font.measure(value, size, -1) : undefined;
  };
  const titleY = 770;
  let failure: Error = new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
  for (let titleSize = TITLE_FONT_SIZE; titleSize >= MIN_TITLE_FONT_SIZE; titleSize -= 4) {
    const titleLineHeight = Math.round(titleSize * TITLE_LINE_HEIGHT / TITLE_FONT_SIZE);
    for (let bodySize = BODY_FONT_SIZE; bodySize >= MIN_BODY_FONT_SIZE; bodySize -= 2) {
      const bodyLineHeight = Math.round(bodySize * BODY_LINE_HEIGHT / BODY_FONT_SIZE);
      try {
        const headlineLines = wrapLines(headline, titleSize, 916, measure(options.headingFamily, 700, titleSize));
        const bodyLines = body.trim() ? wrapLines(body, bodySize, 900, measure(options.bodyFamily, 400, bodySize)) : [];
        if (headlineLines.length > 3 || bodyLines.length > 4) { failure = new Error('CAROUSEL_RENDER_COPY_OVERFLOW'); continue; }
        const bodyY = titleY + (headlineLines.length - 1) * titleLineHeight + Math.round(titleSize * 104 / TITLE_FONT_SIZE);
        const finalBodyBaseline = bodyLines.length ? bodyY + (bodyLines.length - 1) * bodyLineHeight : 0;
        if (bodyLines.length && finalBodyBaseline + bodySize > FOOTER_SAFE_TOP) { failure = new Error('CAROUSEL_RENDER_COPY_OVERFLOW'); continue; }
        return { headlineLines, bodyLines, roleLabelY: ROLE_LABEL_Y, titleY, bodyY, titleSize, titleLineHeight, bodySize, bodyLineHeight };
      } catch (error) { failure = error instanceof Error ? error : failure; }
    }
  }
  throw failure;
}

export type DefaultLayoutInput = {
  headline: string;
  body: string;
  role: string;
  strategy: 'catalog-image' | 'generated-context' | 'typographic' | 'infographic';
  brandName: string;
  colors: string[];
  index: number;
  total: number;
  hasBackgroundImage: boolean;
  /** Brand typography from the BrandKit; only families bundled with the app are applied. */
  headingFont?: string;
  bodyFont?: string;
  fonts?: FontResolver;
  /** Brand logo asset; when set the logo replaces the written brand name at the top. */
  logoAssetId?: string;
  /** Small line above the headline (the eyebrow); the brand name when absent. */
  kicker?: string;
  /** Headline words shown in the brand accent colour. */
  accentWords?: string[];
  /** Headlines are set in capitals (the house style); false keeps the copy as written. */
  caps?: boolean;
  /** Short call-to-action shown as a button under the copy. */
  cta?: string;
  /** Catalog product shown as a card; title and price come only from the reviewed page, never from the model. */
  product?: { title?: string; price?: string };
  /** Shop address and site, shown in the footer of the closing slide instead of the slide number. */
  address?: string;
  site?: string;
  /** Surface hint from the style preset; a clearly light or dark brand colour still wins. */
  themeTone?: ThemeTone;
  /** Canvas format of the slide; absent means 4:5 (1080×1350) and the layout then carries no `canvas`. */
  format?: CanvasFormat;
};

/** The house layout used for every generated slide before any user edit. */
export function buildDefaultSlideLayout(input: DefaultLayoutInput): SlideLayout {
  const geo = geoOf(input.format);
  const theme = resolveSlideTheme(input.colors, input.themeTone);
  const { accent, secondary } = theme;
  const ownSurface = input.strategy === 'typographic' || (input.strategy === 'infographic' && !input.hasBackgroundImage) || (input.strategy === 'catalog-image' && input.hasBackgroundImage);
  // Text sits on the brand surface for slides without a photo; over a photo the dark shade keeps it white.
  const ink = ownSurface ? theme.text : '#FFFFFF';
  const inkBody = ownSurface ? theme.body : '#E9E9E9';
  const shaded = !ownSurface || theme.tone === 'dark';
  const accentWordFill = ownSurface ? theme.accentText : contrastRatio(accent, '#071018') >= AA_LARGE ? accent : '#FFFFFF';
  const headingFamily = input.fonts && input.headingFont && input.fonts(input.headingFont, 700) ? `${input.headingFont}, sans-serif` : undefined;
  const bodyFamily = input.fonts && input.bodyFont && input.fonts(input.bodyFont, 400) ? `${input.bodyFont}, sans-serif` : undefined;
  const headline = input.caps === false ? input.headline : input.headline.toUpperCase();
  const layout = carouselTextLayout(headline, input.body, { headingFamily, bodyFamily, fonts: input.fonts });
  const elements: LayoutElement[] = [];
  if (input.strategy === 'typographic') {
    elements.push(
      { id: 'base', kind: 'rect', x: 0, y: 0, width: SLIDE_WIDTH, height: geo.height, fill: theme.background },
      { id: 'orb-1', kind: 'circle', cx: 910, cy: 205, r: 270, fill: accent, opacity: 0.18 },
      { id: 'orb-2', kind: 'circle', cx: 165, cy: geo.by(1180), r: 340, fill: secondary, opacity: 0.12 },
    );
  } else if (input.strategy === 'infographic' && !input.hasBackgroundImage) {
    elements.push(
      { id: 'base', kind: 'rect', x: 0, y: 0, width: SLIDE_WIDTH, height: geo.height, fill: theme.background },
      { id: 'orb-1', kind: 'circle', cx: 910, cy: 200, r: 300, fill: secondary, opacity: 0.19 },
      { id: 'orb-2', kind: 'circle', cx: 120, cy: geo.my(780), r: 250, fill: accent, opacity: 0.12 },
    );
  }
  const productCard = input.strategy === 'catalog-image' && input.hasBackgroundImage;
  if (productCard) {
    elements.push(
      { id: 'base', kind: 'rect', x: 0, y: 0, width: SLIDE_WIDTH, height: geo.height, fill: theme.background },
      { id: 'orb-1', kind: 'circle', cx: 960, cy: 120, r: 260, fill: accent, opacity: 0.16 },
    );
  }
  // The text block is anchored to the bottom over a picture and centred on a plain background.
  const nTitle = layout.headlineLines.length, nBody = layout.bodyLines.length;
  const kickerGap = Math.round(layout.titleSize * 0.8) + 34;
  const bodyGap = layout.bodySize + 44;
  const cta = input.cta?.trim().toUpperCase();
  // Without a body the button sits right under the headline; the other formats leave it a little more air so the boxes do not touch.
  const ctaAir = cta && !nBody && geo.format !== '4:5' ? 18 : 0;
  const ctaSpace = cta ? 64 + ctaAir : 0;
  const blockHeight = kickerGap + (nTitle - 1) * layout.titleLineHeight + (nBody ? bodyGap + (nBody - 1) * layout.bodyLineHeight : 0) + ctaSpace;
  const centred = input.strategy === 'typographic' || (input.strategy === 'infographic' && !input.hasBackgroundImage);
  const kickerY = centred ? Math.round((geo.by(1170) + geo.dt - blockHeight) / 2) + 22 : geo.by(1130) - blockHeight;
  const titleY = kickerY + kickerGap;
  const bodyY = titleY + (nTitle - 1) * layout.titleLineHeight + bodyGap;
  if (productCard) {
    const cardTop = geo.ty(84), cardBottom = kickerY - 64;
    const title = input.product?.title?.trim(), price = input.product?.price?.trim();
    const infoHeight = title || price ? 104 : 0;
    elements.push({ id: 'product-card', kind: 'product', x: 84, y: cardTop, width: 912, height: Math.max(200, cardBottom - cardTop), rx: 32, fill: '#FFFFFF', padding: 36, ...(infoHeight ? { infoHeight } : {}) });
    const lineY = cardTop + Math.max(200, cardBottom - cardTop) - 42;
    if (title) {
      const font = input.fonts?.(bodyFamily ?? 'Arial,sans-serif', 600);
      elements.push({ id: 'product-title', kind: 'text', text: oneLine(title, 30, price ? 560 : 830, font ? value => font.measure(value, 30, 0) : undefined), x: 124, y: lineY, fontSize: 30, weight: 600, fill: '#111111', wrapWidth: price ? 580 : 840, maxLines: 1, fontFamily: bodyFamily ?? 'Arial,sans-serif' });
    }
    if (price) elements.push({ id: 'product-price', kind: 'text', text: price, x: 956, y: lineY + 4, fontSize: 44, weight: 800, fill: readableOn(accent) === '#111111' ? '#111111' : accent, anchor: 'end', maxLines: 1, fontFamily: headingFamily ?? 'Arial,sans-serif' });
  }
  // Price tag over a picture: the product's name and verified price on a dark plate above the copy.
  const tagTitle = input.product?.title?.trim(), tagPrice = input.product?.price?.trim();
  const tagTop = kickerY - 40 - 112;
  if (!productCard && (tagTitle || tagPrice) && !centred && tagTop >= geo.ty(120)) {
    const font = input.fonts?.(bodyFamily ?? 'Arial,sans-serif', 600);
    elements.push({ id: 'price-tag', kind: 'rect', x: 84, y: tagTop, width: 912, height: 112, rx: 28, fill: '#1E2022', opacity: 0.9 });
    if (tagTitle) elements.push({ id: 'price-tag-title', kind: 'text', text: oneLine(tagTitle, 30, tagPrice ? 560 : 800, font ? value => font.measure(value, 30, 0) : undefined), x: 120, y: tagTop + 68, fontSize: 30, weight: 600, fill: '#FFFFFF', wrapWidth: tagPrice ? 580 : 820, maxLines: 1, fontFamily: bodyFamily ?? 'Arial,sans-serif' });
    if (tagPrice) elements.push({ id: 'price-tag-price', kind: 'text', text: tagPrice, x: 960, y: tagTop + 72, fontSize: 44, weight: 800, fill: accent, anchor: 'end', maxLines: 1, fontFamily: headingFamily ?? 'Arial,sans-serif' });
  }
  elements.push(
    ...(productCard || !shaded ? [] : [{ id: 'shade', kind: 'shade' as const }]),
    { id: 'brand-bar', kind: 'rect', x: 84, y: kickerY - 14, width: 44, height: 8, rx: 2, fill: accent },
    { id: 'brand-name', kind: 'text', text: (input.kicker?.trim() || input.brandName).toUpperCase(), x: 142, y: kickerY, fontSize: 28, weight: 700, fill: ink, opacity: 0.82, letterSpacing: 2, wrapWidth: 850, maxLines: 1, fontFamily: headingFamily ?? 'Arial,sans-serif' },
    { id: 'headline', kind: 'text', text: headline, x: 82, y: titleY, fontSize: layout.titleSize, lineHeight: layout.titleLineHeight, weight: headingFamily ? 700 : 750, fill: ink, letterSpacing: -1, wrapWidth: 916, maxLines: 3, ...(input.accentWords?.length ? { accentWords: input.accentWords, accentFill: accentWordFill } : {}), ...(headingFamily ? { fontFamily: headingFamily } : {}) },
  );
  if (nBody) {
    elements.push({ id: 'body', kind: 'text', text: input.body, x: 84, y: bodyY, fontSize: layout.bodySize, lineHeight: layout.bodyLineHeight, weight: bodyFamily ? 400 : 450, fill: inkBody, letterSpacing: -1, wrapWidth: 900, maxLines: 4, ...(bodyFamily ? { fontFamily: bodyFamily } : {}) });
  }
  if (cta) {
    const lastBaseline = nBody ? bodyY + (nBody - 1) * layout.bodyLineHeight : titleY + (nTitle - 1) * layout.titleLineHeight;
    const top = lastBaseline + 6 + ctaAir;
    const font = input.fonts?.(headingFamily ?? 'Arial,sans-serif', 700);
    const textWidth = font ? font.measure(cta, 30, 1.5) : Array.from(cta).length * 30 * 0.66;
    const width = Math.min(916, Math.max(220, Math.round(textWidth) + 88));
    elements.push(
      { id: 'cta-button', kind: 'rect', x: 84, y: top, width, height: 76, rx: 38, fill: accent },
      { id: 'cta-label', kind: 'text', text: cta, x: 84 + Math.round(width / 2), y: top + 49, fontSize: 30, weight: 700, fill: theme.onAccent, letterSpacing: 1.5, anchor: 'middle', wrapWidth: 900, maxLines: 1, fontFamily: headingFamily ?? 'Arial,sans-serif' },
    );
  }
  const contact = input.index === input.total - 1 ? [input.site?.trim().toUpperCase(), input.address?.trim()].filter(Boolean).join('  ·  ') : '';
  const footerFont = input.fonts?.('Arial,sans-serif', 600);
  elements.push(
    { id: 'counter', kind: 'text', text: `${String(input.index + 1).padStart(2, '0')} / ${String(input.total).padStart(2, '0')}`, x: 84, y: geo.by(1246), fontSize: 28, weight: 600, fill: ink, opacity: 0.6, letterSpacing: 1, fontFamily: 'Arial,sans-serif', ...(contact ? { hidden: true } : {}) },
    ...(contact ? [{ id: 'brand-address', kind: 'text' as const, text: oneLine(contact, 26, input.logoAssetId ? 560 : 600, footerFont ? value => footerFont.measure(value, 26, 0) : undefined), x: 84, y: geo.by(1246), fontSize: 26, weight: 600, fill: ink, opacity: 0.75, maxLines: 1, wrapWidth: 620, fontFamily: 'Arial,sans-serif' }] : []),
    { id: 'brand-footer', kind: 'text', text: input.brandName, x: 996, y: geo.by(1246), fontSize: 26, weight: 700, fill: ink, opacity: 0.8, anchor: 'end', fontFamily: 'Arial,sans-serif', ...(input.logoAssetId ? { hidden: true } : {}) },
    ...(input.logoAssetId ? [{ id: 'logo', kind: 'logo' as const, assetId: input.logoAssetId, x: 676, y: geo.by(1214), width: 320, height: 46, align: 'end' as const }] : []),
  );
  return { version: 1, ...(input.format && input.format !== '4:5' ? { canvas: { width: 1080 as const, height: geo.height as 1080 | 1920 } } : {}), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements };
}

/** The first line of a long product name, ending with an ellipsis when cut. */
function oneLine(text: string, fontSize: number, width: number, measure?: (value: string) => number) {
  const size = measure ?? ((value: string) => Array.from(value).length * fontSize * 0.56);
  if (size(text) <= width) return text;
  let cut = text;
  while (cut.length > 1 && size(`${cut}…`) > width) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** Dark text on light accents (yellow, lime), white on dark ones. */
export function readableOn(color: string) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#111111' : '#FFFFFF';
}

function normaliseWord(value: string) {
  return value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Accent mark under/behind one word (shared by the outline and the measured-text paths). */
function accentMark(style: AccentStyle, x: number, w: number, baseline: number, fs: number, fill: string, opacity: string) {
  if (style === 'highlight') {
    const pad = Math.round(fs * 0.12), top = baseline - fs * 0.78, h = fs * 0.98;
    return `<path d="M${+(x - pad).toFixed(1)} ${+(top + fs * 0.03).toFixed(1)}L${+(x + w + pad).toFixed(1)} ${+top.toFixed(1)}L${+(x + w + pad).toFixed(1)} ${+(top + h).toFixed(1)}L${+(x - pad).toFixed(1)} ${+(top + h - fs * 0.03).toFixed(1)}Z" fill="${fill}"${opacity}/>`;
  }
  if (style === 'underline') {
    const thick = Math.max(4, Math.round(fs * 0.075));
    return `<rect x="${+x.toFixed(1)}" y="${+(baseline + fs * 0.12).toFixed(1)}" width="${+w.toFixed(1)}" height="${thick}" rx="${thick / 2}" fill="${fill}"${opacity}/>`;
  }
  if (style === 'squiggle') {
    const amp = Math.max(3, fs * 0.05), period = Math.max(14, fs * 0.26), y0 = baseline + fs * 0.17;
    let d = `M${+x.toFixed(1)} ${+y0.toFixed(1)}`;
    for (let at = x, up = true; at < x + w; at += period / 2, up = !up) d += `Q${+(at + period / 4).toFixed(1)} ${+(y0 + (up ? -amp : amp) * 2).toFixed(1)} ${+(at + period / 2).toFixed(1)} ${+y0.toFixed(1)}`;
    return `<path d="${d}" fill="none" stroke="${fill}" stroke-width="${Math.max(3, Math.round(fs * 0.05))}" stroke-linecap="round"${opacity}/>`;
  }
  return '';
}

/**
 * A text measured with bundled metrics but drawn as <text> (the renderer and the browser draw the real font): one <text> per line
 * placed at its measured left edge, accent words as coloured <tspan>s, and highlight / underline / squiggle marks behind them.
 */
function measuredTextSvg(element: Extract<LayoutElement, { kind: 'text' }>, font: GlyphFont, lines: string[]) {
  const spacing = element.letterSpacing ?? 0, fs = element.fontSize;
  const lineHeight = element.lineHeight ?? Math.round(fs * 1.2);
  const accent = new Set((element.accentWords ?? []).flatMap(phrase => phrase.split(/\s+/u)).map(normaliseWord).filter(Boolean));
  const opacity = element.opacity !== undefined ? ` opacity="${element.opacity}"` : '';
  const style = element.accentStyle ?? 'color';
  const paint = element.hollow
    ? `fill="none" stroke="${element.fill}" stroke-width="${element.strokeWidth ?? Math.max(1.5, fs / 40)}" stroke-linejoin="round"`
    : element.stroke ? `fill="${element.fill}" stroke="${element.stroke}" stroke-width="${element.strokeWidth ?? Math.max(1.5, fs / 30)}" stroke-linejoin="round" paint-order="stroke"` : `fill="${element.fill}"`;
  const fontAttrs = [`font-family="${escapeXml(element.fontFamily ?? DEFAULT_FONT)}"`, `font-size="${fs}"`, `font-weight="${element.weight}"`, ...(spacing ? [`letter-spacing="${spacing}"`] : [])].join(' ');
  const wordInk = style === 'highlight' ? (element.accentInk ?? element.fill) : style === 'color' ? element.accentFill : undefined;
  return lines.map((line, index) => {
    const width = font.measure(line, fs, spacing) - (spacing ? spacing : 0);
    const left = element.anchor === 'end' ? element.x - width : element.anchor === 'middle' ? element.x - width / 2 : element.x;
    const baseline = element.y + index * lineHeight;
    if (!accent.size || !element.accentFill) return `<text x="${+left.toFixed(1)}" y="${baseline}" ${paint}${opacity} ${fontAttrs} xml:space="preserve">${escapeXml(line)}</text>`;
    let offset = 0, marks = '';
    const spans = line.split(/(\s+)/u).map(part => {
      const x = left + font.measure(line.slice(0, offset), fs, spacing);
      offset += part.length;
      if (!part.trim() || !accent.has(normaliseWord(part))) return escapeXml(part);
      marks += accentMark(style, x, font.measure(part, fs, spacing) - spacing, baseline, fs, element.accentFill!, opacity);
      return wordInk ? `<tspan ${element.hollow ? `stroke="${wordInk}"` : `fill="${wordInk}"`}>${escapeXml(part)}</tspan>` : escapeXml(part);
    }).join('');
    return `${marks}<text x="${+left.toFixed(1)}" y="${baseline}" ${paint}${opacity} ${fontAttrs} xml:space="preserve">${spans}</text>`;
  }).join('');
}

function textSvg(element: Extract<LayoutElement, { kind: 'text' }>, fonts?: FontResolver) {
  const font = textFontOf(element, fonts);
  const spacing = element.letterSpacing ?? 0;
  const lines = element.wrapWidth
    ? wrapLines(element.text, element.fontSize, element.wrapWidth, font ? value => font.measure(value, element.fontSize, spacing) : undefined)
    : [element.text];
  if (element.maxLines && lines.length > element.maxLines) throw new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
  if (font && !font.path) return measuredTextSvg(element, font, lines);
  if (font?.path) {
    const outlined = font as GlyphFont & { path: NonNullable<GlyphFont['path']> };
    const lineHeight = element.lineHeight ?? Math.round(element.fontSize * 1.2);
    const accent = new Set((element.accentWords ?? []).flatMap(phrase => phrase.split(/\s+/u)).map(normaliseWord).filter(Boolean));
    const opacity = element.opacity !== undefined ? ` opacity="${element.opacity}"` : '';
    const style = element.accentStyle ?? 'color';
    const outline = (color: string) => element.hollow
      ? ` fill="none" stroke="${color}" stroke-width="${element.strokeWidth ?? Math.max(1.5, element.fontSize / 40)}" stroke-linejoin="round"`
      : element.stroke ? ` fill="${color}" stroke="${element.stroke}" stroke-width="${element.strokeWidth ?? Math.max(1.5, element.fontSize / 30)}" stroke-linejoin="round" paint-order="stroke"` : ` fill="${color}"`;
    // Outlined glyphs: a font's contours may overlap (variable fonts, digits such as 5), and stroking each contour would draw the
    // inner overlap as a stray line. The stroke is drawn twice as wide and the glyph's own union (nonzero fill) is cut out of it by a mask.
    const glyph = (d: string, color: string) => {
      if (!element.hollow) return `<path d="${d}"${outline(color)}${opacity}/>`;
      const id = `hm-${fnv(d)}`, width = (element.strokeWidth ?? Math.max(1.5, element.fontSize / 40)) * 2;
      return `<mask id="${id}" maskUnits="userSpaceOnUse" x="-600" y="-600" width="2400" height="3200"><rect x="-600" y="-600" width="2400" height="3200" fill="#FFFFFF"/><path d="${d}" fill="#000000"/></mask><path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linejoin="round" mask="url(#${id})"${opacity}/>`;
    };
    return lines.map((line, index) => {
      const width = outlined.measure(line, element.fontSize, spacing);
      const left = element.anchor === 'end' ? element.x - width : element.anchor === 'middle' ? element.x - width / 2 : element.x;
      const baseline = element.y + index * lineHeight;
      const accentFill = element.accentFill;
      if (!accent.size || !accentFill) return `${glyph(outlined.path(line, left, baseline, element.fontSize, spacing), element.fill)}`;
      // Highlighted words are drawn on their own so that only they change.
      let offset = 0;
      return line.split(/(\s+)/u).map(part => {
        const x = left + outlined.measure(line.slice(0, offset), element.fontSize, spacing);
        offset += part.length;
        if (!part.trim()) return '';
        const marked = accent.has(normaliseWord(part));
        if (!marked) return `${glyph(outlined.path(part, x, baseline, element.fontSize, spacing), element.fill)}`;
        const w = outlined.measure(part, element.fontSize, spacing), fs = element.fontSize;
        if (style === 'highlight') {
          const pad = Math.round(fs * 0.12), top = baseline - fs * 0.78, h = fs * 0.98;
          return `<path d="M${+(x - pad).toFixed(1)} ${+(top + fs * 0.03).toFixed(1)}L${+(x + w + pad).toFixed(1)} ${+top.toFixed(1)}L${+(x + w + pad).toFixed(1)} ${+(top + h).toFixed(1)}L${+(x - pad).toFixed(1)} ${+(top + h - fs * 0.03).toFixed(1)}Z" fill="${accentFill}"${opacity}/>${glyph(outlined.path(part, x, baseline, fs, spacing), element.accentInk ?? element.fill)}`;
        }
        if (style === 'underline') {
          const thick = Math.max(4, Math.round(fs * 0.075));
          return `<rect x="${+x.toFixed(1)}" y="${+(baseline + fs * 0.12).toFixed(1)}" width="${+w.toFixed(1)}" height="${thick}" rx="${thick / 2}" fill="${accentFill}"${opacity}/>${glyph(outlined.path(part, x, baseline, fs, spacing), element.fill)}`;
        }
        if (style === 'squiggle') {
          const amp = Math.max(3, fs * 0.05), period = Math.max(14, fs * 0.26), y0 = baseline + fs * 0.17;
          let d = `M${+x.toFixed(1)} ${+y0.toFixed(1)}`;
          for (let at = x, up = true; at < x + w; at += period / 2, up = !up) d += `Q${+(at + period / 4).toFixed(1)} ${+(y0 + (up ? -amp : amp) * 2).toFixed(1)} ${+(at + period / 2).toFixed(1)} ${+y0.toFixed(1)}`;
          return `<path d="${d}" fill="none" stroke="${accentFill}" stroke-width="${Math.max(3, Math.round(fs * 0.05))}" stroke-linecap="round"${opacity}/>${glyph(outlined.path(part, x, baseline, fs, spacing), element.fill)}`;
        }
        return `${glyph(outlined.path(part, x, baseline, fs, spacing), accentFill)}`;
      }).join('');
    }).join('');
  }
  const attributes = [
    `x="${element.x}"`, `y="${element.y}"`, element.hollow ? `fill="none" stroke="${element.fill}" stroke-width="${element.strokeWidth ?? 2}"` : `fill="${element.fill}"`,
    ...(element.stroke && !element.hollow ? [`stroke="${element.stroke}"`, `stroke-width="${element.strokeWidth ?? 2}"`, 'paint-order="stroke"'] : []),
    ...(element.opacity !== undefined ? [`opacity="${element.opacity}"`] : []),
    `font-family="${escapeXml(element.fontFamily ?? DEFAULT_FONT)}"`, `font-size="${element.fontSize}"`, `font-weight="${element.weight}"`,
    ...(element.letterSpacing !== undefined ? [`letter-spacing="${element.letterSpacing}"`] : []),
    ...(element.anchor && element.anchor !== 'start' ? [`text-anchor="${element.anchor}"`] : []),
  ].join(' ');
  if (!element.wrapWidth) return `<text ${attributes}>${escapeXml(element.text)}</text>`;
  const lineHeight = element.lineHeight ?? Math.round(element.fontSize * 1.2);
  return `<text ${attributes}>${lines.map((line, index) => `<tspan x="${element.x}" dy="${index === 0 ? 0 : lineHeight}">${escapeXml(line)}</tspan>`).join('')}</text>`;
}

/** Pure SVG overlay for the validated layout; hidden elements are skipped. */
export function layoutToSvg(value: SlideLayout, fonts?: FontResolver, images?: ImageResolver): string {
  const layout = slideLayout.parse(value);
  const size = canvasOf(layout);
  const tilt = (element: { rotate?: { deg: number; cx: number; cy: number } }, markup: string) => element.rotate && markup ? `<g transform="rotate(${element.rotate.deg} ${element.rotate.cx} ${element.rotate.cy})">${markup}</g>` : markup;
  const blended = (element: { blend?: BlendMode }, markup: string) => element.blend && markup ? `<g style="mix-blend-mode:${element.blend}">${markup}</g>` : markup;
  const opacityOf = (element: { opacity?: number }) => element.opacity !== undefined ? ` opacity="${element.opacity}"` : '';
  const parts = layout.elements.filter(element => !element.hidden).map(element => {
    switch (element.kind) {
      case 'rect': return blended(element, tilt(element, `<rect x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}"${element.rx !== undefined ? ` rx="${element.rx}"` : ''} fill="${element.fill}"${element.opacity !== undefined ? ` opacity="${element.opacity}"` : ''}/>`));
      case 'circle': return blended(element, `<circle cx="${element.cx}" cy="${element.cy}" r="${element.r}" fill="${element.fill}"${element.opacity !== undefined ? ` opacity="${element.opacity}"` : ''}/>`);
      case 'path': {
        const key = `p-${element.id}-${fnv(`${element.fill}${element.fill2}${element.angle}${element.width}${element.height}`)}`;
        let fill = element.fill ? `fill="${element.fill}"` : 'fill="none"';
        let defs = '';
        if (element.fill && element.fill2) {
          const rad = (element.angle ?? 90) * Math.PI / 180;
          const dx = Math.cos(rad) / 2, dy = Math.sin(rad) / 2;
          defs = `<defs><linearGradient id="${key}" x1="${+(0.5 - dx).toFixed(3)}" y1="${+(0.5 - dy).toFixed(3)}" x2="${+(0.5 + dx).toFixed(3)}" y2="${+(0.5 + dy).toFixed(3)}"><stop offset="0" stop-color="${element.fill}"/><stop offset="1" stop-color="${element.fill2}"/></linearGradient></defs>`;
          fill = `fill="url(#${key})"`;
        }
        const stroke = element.stroke && element.strokeWidth ? ` stroke="${element.stroke}" stroke-width="${element.strokeWidth}" stroke-linejoin="round"${element.cap ? ` stroke-linecap="${element.cap}"` : ''}${element.dash?.length ? ` stroke-dasharray="${element.dash.join(' ')}"` : ''}` : '';
        const shape = `${defs}<path d="${element.d}" transform="translate(${element.x} ${element.y})" ${fill}${element.evenodd ? ' fill-rule="evenodd"' : ''}${stroke}${opacityOf(element)}/>`;
        return blended(element, tilt(element, shape));
      }
      case 'pattern': {
        const key = `t-${element.id}-${fnv(`${element.style}${element.fill}${element.size}${element.weight}${element.angle}${element.seed}`)}`;
        const w = element.weight ?? 0, r = element.size;
        const turn = element.angle ? ` patternTransform="rotate(${element.angle})"` : '';
        const cell = (inner: string) => `<defs><pattern id="${key}" x="${element.x}" y="${element.y}" width="${r}" height="${r}" patternUnits="userSpaceOnUse"${turn}>${inner}</pattern></defs>`;
        const clip = element.rx ? `<defs><clipPath id="${key}-c"><rect x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}" rx="${element.rx}"/></clipPath></defs>` : '';
        const rect = `<rect x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}"`;
        let body: string;
        if (element.style === 'grain') {
          // Film grain: monochrome fractal noise whose alpha carries the grain; `size` is the grain scale (small = fine).
          const frequency = +(1.6 / Math.max(1, r)).toFixed(4);
          const [cr, cg, cb] = [1, 3, 5].map(i => +(parseInt(element.fill.slice(i, i + 2), 16) / 255).toFixed(3));
          body = `<defs><filter id="${key}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feTurbulence type="fractalNoise" baseFrequency="${frequency}" numOctaves="2" seed="${element.seed ?? 3}" stitchTiles="stitch"/><feColorMatrix type="matrix" values="0 0 0 0 ${cr}  0 0 0 0 ${cg}  0 0 0 0 ${cb}  0 0 0 -1.8 1.25"/></filter></defs>${rect} filter="url(#${key})"${opacityOf(element)}/>`;
        } else {
          const mark = element.style === 'dots' ? `<circle cx="${r / 2}" cy="${r / 2}" r="${w || +(r * 0.18).toFixed(2)}" fill="${element.fill}"/>`
            : element.style === 'lines' ? `<rect width="${r}" height="${w || Math.max(1, +(r * 0.12).toFixed(2))}" fill="${element.fill}"/>`
            : element.style === 'grid' ? `<path d="M0 0H${r}M0 0V${r}" stroke="${element.fill}" stroke-width="${w || Math.max(1, +(r * 0.06).toFixed(2))}" fill="none"/>`
            : element.style === 'cross' ? `<path d="M${r / 2 - (w || r * 0.2)} ${r / 2}H${r / 2 + (w || r * 0.2)}M${r / 2} ${r / 2 - (w || r * 0.2)}V${r / 2 + (w || r * 0.2)}" stroke="${element.fill}" stroke-width="${Math.max(1, +(r * 0.06).toFixed(2))}" fill="none"/>`
            : `<rect width="${r / 2}" height="${r / 2}" fill="${element.fill}"/><rect x="${r / 2}" y="${r / 2}" width="${r / 2}" height="${r / 2}" fill="${element.fill}"/>`;
          body = `${cell(mark)}${rect} fill="url(#${key})"${opacityOf(element)}/>`;
        }
        return blended(element, element.rx ? `${clip}<g clip-path="url(#${key}-c)">${body}</g>` : body);
      }
      case 'shade': return `<defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#071018" stop-opacity=".12"/><stop offset=".34" stop-color="#071018" stop-opacity=".1"/><stop offset=".62" stop-color="#071018" stop-opacity=".78"/><stop offset="1" stop-color="#071018" stop-opacity=".98"/></linearGradient></defs><rect width="${size.width}" height="${size.height}" fill="url(#shade)"/>`;
      case 'gradient': return blended(element, ((): string => {
        if (element.direction === 'radial') {
          // Centre `from` fading to `to` at the edge of the inscribed ellipse; an eased falloff keeps the glow free of visible rings.
          const stops = [[0, 1], [0.3, 0.72], [0.55, 0.38], [0.8, 0.12], [1, 0]].map(([offset, k]) => `<stop offset="${offset}" stop-color="${element.fill}" stop-opacity="${+(element.to + (element.from - element.to) * k).toFixed(4)}"/>`).join('');
          return `<defs><radialGradient id="g-${element.id}" cx="0.5" cy="0.5" r="0.5">${stops}</radialGradient></defs><rect x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}" fill="url(#g-${element.id})"${element.opacity !== undefined ? ` opacity="${element.opacity}"` : ''}/>`;
        }
        const [x1, y1, x2, y2] = ({ down: [0, 0, 0, 1], up: [0, 1, 0, 0], left: [1, 0, 0, 0], right: [0, 0, 1, 0] } as const)[element.direction as 'down'];
        return `<defs><linearGradient id="g-${element.id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${element.fill}" stop-opacity="${element.from}"/><stop offset="1" stop-color="${element.fill}" stop-opacity="${element.to}"/></linearGradient></defs><rect x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}" fill="url(#g-${element.id})"${element.opacity !== undefined ? ` opacity="${element.opacity}"` : ''}/>`;
      })());
      case 'image': {
        const picture = images?.(element.assetId);
        if (!picture) return '';
        const crop = imageCrop({ width: element.naturalWidth, height: element.naturalHeight }, element, element.fit, element.zoom, element.focusX, element.focusY);
        const clip = `clip-${element.id}-${[element.x, element.y, element.width, element.height, element.rx ?? 0].map(Math.round).join('-')}`;
        return `<g${element.opacity !== undefined ? ` opacity="${element.opacity}"` : ''}><clipPath id="${clip}"><rect x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}"${element.rx ? ` rx="${element.rx}"` : ''}/></clipPath><image href="${escapeXml(picture.href)}" x="${+(element.x + crop.x).toFixed(2)}" y="${+(element.y + crop.y).toFixed(2)}" width="${+crop.width.toFixed(2)}" height="${+crop.height.toFixed(2)}" preserveAspectRatio="none" clip-path="url(#${clip})"/></g>`;
      }
      case 'text': return tilt(element, textSvg(element, fonts));
      case 'product': {
        const pad = element.padding ?? 0;
        const picture = images?.(SLIDE_PICTURE);
        const box = { x: element.x + pad, y: element.y + pad, width: Math.max(1, element.width - 2 * pad), height: Math.max(1, element.height - 2 * pad - (element.infoHeight ?? 0)) };
        return `<g${element.opacity !== undefined ? ` opacity="${element.opacity}"` : ''}><rect x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}"${element.rx !== undefined ? ` rx="${element.rx}"` : ''} fill="${element.fill}"/>`
          + (picture ? `<image href="${escapeXml(picture.href)}" x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" preserveAspectRatio="xMidYMid meet"/>` : '') + '</g>';
      }
      case 'logo': {
        const image = images?.(element.assetId);
        return image ? `<image href="${escapeXml(image.href)}" x="${element.x}" y="${element.y}" width="${element.width}" height="${element.height}" preserveAspectRatio="${element.align === 'end' ? 'xMaxYMid' : 'xMinYMid'} meet"${element.opacity !== undefined ? ` opacity="${element.opacity}"` : ''}/>` : '';
      }
    }
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}" viewBox="0 0 ${size.width} ${size.height}">${parts.join('')}</svg>`;
}

/** A photo replaces the generated backdrop: hide the plain base and decorative circles, keep shading for legibility, reset the crop. */
export function withPhotoBackground(layout: SlideLayout): SlideLayout {
  return slideLayout.parse({
    ...layout,
    background: { zoom: 1, focusX: 0.5, focusY: 0.5 },
    elements: layout.elements.map(element => /^(base|orb-\d|bg-[a-z0-9-]+|glow-\d+)$/u.test(element.id) ? { ...element, hidden: true } : element),
  });
}

/** Edit helpers: pure, return a new validated layout. */
export function updateLayoutElement(layout: SlideLayout, elementId: string, patch: Record<string, unknown>): SlideLayout {
  if (!layout.elements.some(element => element.id === elementId)) throw new Error('CAROUSEL_LAYOUT_ELEMENT_NOT_FOUND');
  return slideLayout.parse({ ...layout, elements: layout.elements.map(element => element.id === elementId ? { ...element, ...patch, id: element.id, kind: element.kind } : element) });
}

/**
 * The button plate and its label are two separate layers. After the label text or size changes, resize the plate
 * to the label (same padding rule as the generator) and keep the label centred on it. Returns the layout unchanged
 * when there is no pair, or when the plate was hidden.
 */
export function fitCtaButton(layout: SlideLayout, measure?: (text: string, fontSize: number, letterSpacing: number) => number): SlideLayout {
  const plate = layout.elements.find(element => element.id === 'cta-button' && element.kind === 'rect');
  const label = layout.elements.find(element => element.id === 'cta-label' && element.kind === 'text');
  if (!plate || plate.kind !== 'rect' || !label || label.kind !== 'text') return layout;
  const letterSpacing = label.letterSpacing ?? 0;
  const textWidth = measure ? measure(label.text, label.fontSize, letterSpacing) : Array.from(label.text).length * (label.fontSize * 0.66 + letterSpacing);
  const width = Math.min(916, Math.max(220, Math.round(textWidth) + 88));
  const centre = plate.x + Math.round(width / 2);
  return slideLayout.parse({ ...layout, elements: layout.elements.map(element => element.id === 'cta-button' ? { ...element, width } : element.id === 'cta-label' ? { ...element, x: centre, anchor: 'middle' } : element) });
}

export type ElementBox = { x: number; y: number; width: number; height: number };

/** Bounding box in slide pixels (text is estimated from the same wrapping used for rendering). */
export function elementBox(element: LayoutElement, size: CanvasSize = { width: SLIDE_WIDTH, height: SLIDE_HEIGHT }): ElementBox {
  switch (element.kind) {
    case 'rect': case 'gradient': case 'logo': case 'product': case 'image': case 'path': case 'pattern': return { x: element.x, y: element.y, width: element.width, height: element.height };
    case 'circle': return { x: element.cx - element.r, y: element.cy - element.r, width: element.r * 2, height: element.r * 2 };
    case 'shade': return { x: 0, y: 0, width: size.width, height: size.height };
    case 'text': {
      let lines = 1, width = 0;
      try {
        const font = textFontOf(element);
        if (element.wrapWidth) { lines = Math.max(1, wrapLines(element.text, element.fontSize, element.wrapWidth, font ? value => font.measure(value, element.fontSize, element.letterSpacing ?? 0) : undefined).length); width = element.wrapWidth; }
      } catch { lines = 1; width = element.wrapWidth ?? 0; }
      if (!width) width = Math.max(40, Math.round(Array.from(element.text).length * element.fontSize * 0.56 + Math.abs(element.letterSpacing ?? 0) * element.text.length));
      const lineHeight = element.lineHeight ?? Math.round(element.fontSize * 1.2);
      const left = element.anchor === 'end' ? element.x - width : element.anchor === 'middle' ? element.x - width / 2 : element.x;
      return { x: left, y: element.y - element.fontSize, width, height: element.fontSize * 0.3 + element.fontSize + (lines - 1) * lineHeight };
    }
  }
}

/** Moves an element by a delta, clamped so it can never be dragged out of reach of the slide. */
export function moveLayoutElement(layout: SlideLayout, elementId: string, dx: number, dy: number): SlideLayout {
  const element = layout.elements.find(item => item.id === elementId);
  if (!element || element.kind === 'shade') return layout;
  const size = canvasOf(layout);
  const clamp = (value: number) => Math.max(-200, Math.min(size.width + 200, Math.round(value)));
  const clampY = (value: number) => Math.max(-200, Math.min(size.height + 200, Math.round(value)));
  if (element.kind === 'circle') return updateLayoutElement(layout, elementId, { cx: clamp(element.cx + dx), cy: clampY(element.cy + dy) });
  const x = clamp(element.x + dx), y = clampY(element.y + dy);
  // A tilted element keeps its pivot on the element, so the pivot travels with it.
  const rotate = (element.kind === 'rect' || element.kind === 'text' || element.kind === 'path') && element.rotate ? { rotate: { ...element.rotate, cx: element.rotate.cx + (x - element.x), cy: element.rotate.cy + (y - element.y) } } : {};
  return updateLayoutElement(layout, elementId, { x, y, ...rotate });
}

const SHARED_STYLE_KEYS = ['fill', 'opacity', 'fontSize', 'weight', 'letterSpacing', 'hidden', 'fontFamily'] as const;

/** Copies look-and-feel (never text or position) of one element to the same-id element on every slide. */
export function applyStyleToAllSlides(layouts: SlideLayout[], source: SlideLayout, elementId: string): SlideLayout[] {
  const from = source.elements.find(item => item.id === elementId);
  if (!from) return layouts;
  return layouts.map(layout => {
    const target = layout.elements.find(item => item.id === elementId);
    if (!target || target.kind !== from.kind) return layout;
    const patch: Record<string, unknown> = {};
    for (const key of SHARED_STYLE_KEYS) if (key in from && (from as Record<string, unknown>)[key] !== undefined) patch[key] = (from as Record<string, unknown>)[key];
    return Object.keys(patch).length ? updateLayoutElement(layout, elementId, patch) : layout;
  });
}
