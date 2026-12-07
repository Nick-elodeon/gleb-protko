import { canvasOf, approximateTextWidth, wrapLines, type LayoutElement, type SlideLayout } from './carousel-layout';
import { metricsFont } from './font-metrics';

/**
 * Deterministic slide checks over the stored layers (no model, no pixels).
 * `error` means the slide is broken and should not be shown as finished;
 * `warning` means a person should look. Every check works from numbers already in the layout.
 */
export type SlideLintSeverity = 'error' | 'warning';
export type SlideLintRule =
  | 'MIN_FONT' | 'MIXED_SCRIPT' | 'TEXT_OVERFLOW' | 'TEXT_OVERLAP' | 'LOGO_OVERLAP' | 'SAFE_ZONE'
  | 'HEADLINE_LONG' | 'BODY_LONG' | 'HIERARCHY' | 'NO_BRAND_COLOR' | 'PRODUCT_SLIDE_WITHOUT_PRODUCT'
  | 'CTA_WITHOUT_ADDRESS' | 'COUNTER_SEQUENCE' | 'ACCENT_INCONSISTENT';
export type SlideLintIssue = { slide: number; rule: SlideLintRule; severity: SlideLintSeverity; element?: string };
export type SlideLintMeta = { role?: string; strategy?: string };
export type SlideLintOptions = {
  brandColors?: string[];
  slides?: SlideLintMeta[];
  /** Exact measurement when a font is at hand; otherwise the renderer's own approximation is used. */
  measure?: (text: string, fontSize: number, letterSpacing: number) => number;
};

const MIN_FONT_SIZE = 24;
const EDGE = 48;
const MAX_HEADLINE_WORDS = 6;
const MAX_BODY_CHARS = 120;
const MIN_HIERARCHY = 1.6;
const FOOTER_IDS = new Set(['counter', 'brand-footer', 'brand-address']);

type TextElement = Extract<LayoutElement, { kind: 'text' }>;
type LogoElement = Extract<LayoutElement, { kind: 'logo' }>;
type Box = { left: number; top: number; right: number; bottom: number };

const isText = (element: LayoutElement): element is TextElement => element.kind === 'text' && !element.hidden;
const isLogo = (element: LayoutElement): element is LogoElement => element.kind === 'logo' && !element.hidden;
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Cyrillic and Latin letters inside one word: a typo that looks right and renders wrong. */
function hasMixedScript(text: string) {
  return text.split(/[\s—–/]+/u).some(word => /[Ѐ-ӿ]/u.test(word) && /[A-Za-zĀ-ſ]/u.test(word));
}

function textLayout(element: TextElement, options: SlideLintOptions) {
  const spacing = element.letterSpacing ?? 0;
  const measure = options.measure ? (value: string) => options.measure!(value, element.fontSize, spacing) : undefined;
  const lineHeight = element.lineHeight ?? Math.round(element.fontSize * 1.2);
  let lines: string[];
  let overflow = false;
  if (element.wrapWidth) {
    try { lines = wrapLines(element.text, element.fontSize, element.wrapWidth, measure); }
    catch { lines = [element.text]; overflow = true; }
    if (element.maxLines && lines.length > element.maxLines) overflow = true;
    // «Не помещается» is a stop, so it is decided with the bundled font's real widths (the table the design engine fits copy with)
    // when the face has one: the rough estimate measures a condensed face (Oswald) as a wide one and stops a headline that fits.
    const font = !options.measure && overflow ? metricsFont(element.fontFamily, element.weight ?? 400) : undefined;
    if (font) {
      try { const real = wrapLines(element.text, element.fontSize, element.wrapWidth, (v) => font.measure(v, element.fontSize, spacing)); overflow = Boolean(element.maxLines && real.length > element.maxLines); }
      catch { /* a word wider than the box: overflow stays */ }
    }
  } else lines = [element.text];
  const widthOf = (value: string) => measure ? measure(value) : approximateTextWidth(value, element.fontSize);
  const width = Math.max(...lines.map(widthOf));
  const anchor = element.anchor ?? 'start';
  const left = anchor === 'start' ? element.x : anchor === 'middle' ? element.x - width / 2 : element.x - width;
  const top = element.y - element.fontSize * 0.85;
  return { box: { left, top, right: left + width, bottom: top + element.fontSize + (lines.length - 1) * lineHeight } as Box, overflow };
}

export function lintSlideLayouts(layouts: SlideLayout[], options: SlideLintOptions = {}): SlideLintIssue[] {
  const issues: SlideLintIssue[] = [];
  const add = (slide: number, rule: SlideLintRule, severity: SlideLintSeverity, element?: string) => issues.push({ slide, rule, severity, ...(element ? { element } : {}) });
  const brand = new Set((options.brandColors ?? []).map(color => color.toUpperCase()));

  layouts.forEach((layout, index) => {
    const slide = index + 1;
    const { width: SLIDE_WIDTH, height: SLIDE_HEIGHT } = canvasOf(layout);
    const texts = layout.elements.filter(isText);
    const boxes = new Map<string, Box>();
    for (const element of texts) {
      if (element.fontSize < MIN_FONT_SIZE) add(slide, 'MIN_FONT', 'error', element.id);
      if (hasMixedScript(element.text)) add(slide, 'MIXED_SCRIPT', 'error', element.id);
      const measured = textLayout(element, options);
      boxes.set(element.id, measured.box);
      if (measured.overflow) add(slide, 'TEXT_OVERFLOW', 'error', element.id);
      const { left, right, bottom } = measured.box;
      if (left < EDGE || right > SLIDE_WIDTH - EDGE || bottom > SLIDE_HEIGHT - EDGE) add(slide, 'SAFE_ZONE', 'warning', element.id);
    }

    const content = texts.filter(element => !FOOTER_IDS.has(element.id));
    for (let a = 0; a < content.length; a += 1) for (let b = a + 1; b < content.length; b += 1) {
      if (overlaps(boxes.get(content[a].id)!, boxes.get(content[b].id)!)) add(slide, 'TEXT_OVERLAP', 'error', `${content[a].id}/${content[b].id}`);
    }
    for (const logo of layout.elements.filter(isLogo)) {
      const logoBox: Box = { left: logo.x, top: logo.y, right: logo.x + logo.width, bottom: logo.y + logo.height };
      for (const element of texts) if (overlaps(boxes.get(element.id)!, logoBox)) add(slide, 'LOGO_OVERLAP', 'error', element.id);
    }

    const headline = texts.find(element => element.id === 'headline');
    const body = texts.find(element => element.id === 'body');
    if (headline && headline.text.trim().split(/\s+/u).length > MAX_HEADLINE_WORDS) add(slide, 'HEADLINE_LONG', 'warning', 'headline');
    if (body && body.text.length > MAX_BODY_CHARS) add(slide, 'BODY_LONG', 'warning', 'body');
    if (headline && body && headline.fontSize / body.fontSize < MIN_HIERARCHY) add(slide, 'HIERARCHY', 'warning', 'headline');

    if (brand.size && !layout.elements.some(element => !element.hidden && 'fill' in element && typeof element.fill === 'string' && brand.has(element.fill.toUpperCase()))) add(slide, 'NO_BRAND_COLOR', 'warning');

    const meta = options.slides?.[index];
    if (meta?.role === 'product-detail' && meta.strategy !== 'catalog-image') add(slide, 'PRODUCT_SLIDE_WITHOUT_PRODUCT', 'warning');
    if (meta?.role === 'cta' || (index === layouts.length - 1 && layout.elements.some(element => element.id === 'cta-label'))) {
      const hasAddress = layout.elements.some(element => !element.hidden && element.kind === 'text' && (element.id === 'brand-address' || /\b[\w-]+\.(?:lv|com|eu|ru|lt|ee)\b/iu.test(element.text)));
      if (layout.elements.some(element => element.id === 'cta-label' && !element.hidden) && !hasAddress) add(slide, 'CTA_WITHOUT_ADDRESS', 'warning', 'cta-label');
    }
    const counter = layout.elements.find(element => element.id === 'counter' && !element.hidden);
    if (counter && counter.kind === 'text' && counter.text.replace(/\s/gu, '') !== `${String(slide).padStart(2, '0')}/${String(layouts.length).padStart(2, '0')}`) add(slide, 'COUNTER_SEQUENCE', 'warning', 'counter');
  });

  const accents = new Set(layouts.map(layout => layout.elements.find(element => element.id === 'brand-bar' && !element.hidden)).filter(Boolean).map(element => (element as { fill: string }).fill.toUpperCase()));
  if (accents.size > 1) add(0, 'ACCENT_INCONSISTENT', 'warning', 'brand-bar');
  return issues;
}

/** Lint a stored carousel: roles and visual strategies come from its composition, colours from the brand snapshot. */
export function lintCarouselPayload(layouts: SlideLayout[], composition: { slides: Array<{ role: string; visual: { strategy: string } }> } | null | undefined, brandSnapshot: unknown): SlideLintIssue[] {
  const kit = (brandSnapshot && typeof brandSnapshot === 'object' ? (brandSnapshot as { kit?: { colors?: unknown } | null }).kit : null) ?? null;
  const colors = Array.isArray(kit?.colors) ? kit.colors.map(color => typeof color === 'string' ? color : (color as { hex?: unknown } | null)?.hex).filter((value): value is string => typeof value === 'string' && /^#[\da-f]{6}$/iu.test(value)) : [];
  return lintSlideLayouts(layouts, { brandColors: colors, slides: (composition?.slides ?? []).map(slide => ({ role: slide.role, strategy: slide.visual.strategy })) });
}
