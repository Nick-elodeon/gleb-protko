import { slideLayout, wrapLines, approximateTextWidth, type CanvasFormat, type LayoutElement, type SlideLayout } from './carousel-layout';
import { geoOf } from './carousel-design/geometry';
import { contrastRatio, ensureContrast, AA_LARGE } from './carousel-theme';

/**
 * Brand-styled slide layout (the brand style pack, `src/lib/content/style-pack.ts`). Pure: the same numbers feed the preview,
 * the export and the lint. It keeps the element ids of the house layout (`base`, `shade`, `brand-name`, `headline`, `body`,
 * `cta-button`, `cta-label`, `counter`, `brand-address`, `brand-footer`, `logo`) so the layer editor, the copy sync and the
 * checks work unchanged. Text is wrapped with the renderer's own width estimate; the wrap width is narrowed by the measured
 * width factor of the brand font so the drawn glyphs stay inside the safe zone.
 */
export const SLIDE_KINDS = ['cover', 'content', 'list', 'quote', 'cta'] as const;
export type SlideKind = (typeof SLIDE_KINDS)[number];
export type SurfaceKind = 'photo' | 'surface' | 'alt' | 'accent';
export type BlockPosition = 'top' | 'center' | 'bottom';

export type SlideStyle = {
  fonts: { heading: string; body: string };
  palette: { surface: string; alt: string; ink: string; body: string; accent: string; onAccent: string; photoInk: string; overlay: string };
  align: 'left' | 'center';
  /** Headlines in capitals. */
  caps: boolean;
  headline: { max: number; min: number; lineHeight: number; weight: number; tracking: number; maxLines: number };
  body: { size: number; min: number; lineHeight: number; weight: number; maxLines: number };
  /** Line above the headline: `bar` = accent dash, `pill` = small accent label (the Polar «no 1. septembra» chip). */
  kicker: { show: boolean; bar: boolean; size: number; tracking: number; pill?: boolean };
  /** Small brand wordmark on every slide (e.g. «POLAR™» top-centre). */
  mark?: { text: string; position: 'top-center' | 'top-left' | 'none'; size: number };
  /** Safe margins on the 1080×1350 canvas (IG profile grid crops 4:5 to 3:4: keep side ≥ 72). */
  margin: { side: number; top: number; bottom: number };
  position: Record<SlideKind, BlockPosition>;
  /** What is behind a slide without a photo; `photo` uses the slide picture when there is one, else the surface. */
  surfaces: Record<SlideKind, SurfaceKind>;
  photo: { overlayOpacity: number; gradient: 'none' | 'bottom' | 'full' };
  /** `glow` = soft lighter areas of the alt colour (reads as the brand's gradient backgrounds). */
  decor: 'none' | 'orbs' | 'rule' | 'frame' | 'glow';
  cta: { shape: 'pill' | 'rect'; caps: boolean };
  footer: { counter: boolean; handle: boolean; logo: 'end' | 'start' | 'none'; size: number };
};

/** Measured glyph width of bundled fonts relative to `approximateTextWidth` (resvg bbox, bold; caps / mixed case). */
export const FONT_WIDTH: Record<string, { caps: number; mixed: number }> = {
  manrope: { caps: 1.08, mixed: 0.98 }, inter: { caps: 1.15, mixed: 1.0 }, montserrat: { caps: 1.23, mixed: 1.09 },
  oswald: { caps: 0.95, mixed: 0.85 }, 'pt sans': { caps: 0.98, mixed: 0.87 }, 'pt serif': { caps: 1.14, mixed: 1.0 },
  lora: { caps: 1.16, mixed: 1.01 }, 'playfair display': { caps: 1.14, mixed: 0.98 }, 'open sans': { caps: 1.13, mixed: 1.05 },
  roboto: { caps: 1.08, mixed: 0.94 }, arial: { caps: 1.1, mixed: 1.0 },
};
export function fontWidthFactor(family: string, caps: boolean) {
  const f = FONT_WIDTH[family.split(',')[0]!.trim().replace(/^['"]|['"]$/gu, '').toLowerCase()] ?? { caps: 1.2, mixed: 1.08 };
  return caps ? f.caps : f.mixed;
}

/** Which layout a composer role gets. A quoted headline is a quote; a body of 2+ lines is a list. */
export function slideKindOf(role: string, headline: string, body: string, index: number, total: number): SlideKind {
  if (index === 0 || role === 'hook') return 'cover';
  if (role === 'cta' || (index === total - 1 && total > 1 && role !== 'benefit' && role !== 'problem')) return 'cta';
  if (/^\s*[«"“„]/u.test(headline)) return 'quote';
  if (listItems(body).length >= 2) return 'list';
  return 'content';
}

/** Items of a list body: one per line, a leading bullet or number is dropped. */
export function listItems(body: string): string[] {
  return body.split(/\r?\n/u).map(l => l.replace(/^\s*(?:[-•–—*]|\d{1,2}[.)])\s*/u, '').trim()).filter(Boolean);
}

export type StyledLayoutInput = {
  headline: string; body: string; role: string;
  strategy: 'catalog-image' | 'generated-context' | 'typographic' | 'infographic';
  brandName: string; index: number; total: number; hasBackgroundImage: boolean;
  logoAssetId?: string; kicker?: string; accentWords?: string[]; cta?: string;
  product?: { title?: string; price?: string }; address?: string; site?: string; handle?: string;
  style: SlideStyle;
  /** Forced kind (tests, editor); otherwise from the role. */
  kind?: SlideKind;
  /** Slide canvas (SA «Формат»): absent = 4:5 1080×1350; 1:1 and 9:16 keep the same margins, Stories also stay clear of the app bars. */
  format?: CanvasFormat;
};

const W = 1080;
const family = (f: string) => `${f}, sans-serif`;

type Fit = { titleSize: number; titleLines: string[]; titleLH: number; bodySize: number; bodyLH: number; bodyLines: string[][] };

function fitText(headline: string, bodyParts: string[], room: { width: number; height: number; fixed: number }, s: SlideStyle): Fit {
  const hw = room.width / fontWidthFactor(s.fonts.heading, s.caps);
  const bw = (room.width - (bodyParts.length > 1 ? 56 : 0)) / fontWidthFactor(s.fonts.body, false);
  let failure: Error = new Error('CAROUSEL_RENDER_COPY_OVERFLOW');
  for (let titleSize = s.headline.max; titleSize >= s.headline.min; titleSize -= 4) {
    const titleLH = Math.round(titleSize * s.headline.lineHeight);
    let titleLines: string[];
    try { titleLines = wrapLines(headline, titleSize, hw); } catch (e) { failure = e as Error; continue; }
    if (titleLines.length > s.headline.maxLines) continue;
    for (let bodySize = s.body.size; bodySize >= s.body.min; bodySize -= 2) {
      const bodyLH = Math.round(bodySize * s.body.lineHeight);
      let bodyLines: string[][];
      try { bodyLines = bodyParts.map(p => wrapLines(p, bodySize, bw)); } catch (e) { failure = e as Error; continue; }
      const count = bodyLines.reduce((n, l) => n + l.length, 0);
      if (count > s.body.maxLines + (bodyParts.length > 1 ? bodyParts.length : 0)) continue;
      const height = room.fixed + titleSize + (titleLines.length - 1) * titleLH + (count ? bodySize * 1.2 + count * bodyLH + (bodyParts.length - 1) * Math.round(bodySize * 0.6) : 0);
      if (height > room.height) continue;
      return { titleSize, titleLines, titleLH, bodySize, bodyLH, bodyLines };
    }
  }
  throw failure;
}

/** The brand layout of one generated slide. Throws `CAROUSEL_RENDER_COPY_OVERFLOW` when the copy cannot fit (caller shortens). */
export function buildStyledSlideLayout(input: StyledLayoutInput): SlideLayout {
  const geo = geoOf(input.format);
  const H = geo.height;
  // Stories 9:16: text, counter and logo stay inside the area the profile bar and the reply bar never cover (layout QA: 250 px at both ends).
  const s: SlideStyle = geo.stories ? { ...input.style, margin: { ...input.style.margin, top: Math.max(input.style.margin.top, 250) + 40, bottom: Math.max(input.style.margin.bottom, 250) + 40 } } : input.style;
  const p = s.palette;
  const kind = input.kind ?? slideKindOf(input.role, input.headline, input.body, input.index, input.total);
  const productCard = input.strategy === 'catalog-image' && input.hasBackgroundImage;
  const photoAllowed = input.hasBackgroundImage && !productCard && (s.surfaces[kind] === 'photo' || input.strategy === 'generated-context' || input.strategy === 'catalog-image');
  const surfaceKind: SurfaceKind = photoAllowed ? 'photo' : s.surfaces[kind] === 'photo' ? 'surface' : s.surfaces[kind];
  const surface = surfaceKind === 'alt' ? p.alt : surfaceKind === 'accent' ? p.accent : p.surface;
  const onPhoto = surfaceKind === 'photo';
  const ink = onPhoto ? p.photoInk : surfaceKind === 'accent' ? ensureContrast(p.onAccent, surface, AA_LARGE) : ensureContrast(p.ink, surface, AA_LARGE);
  const inkBody = onPhoto ? p.photoInk : surfaceKind === 'accent' ? ensureContrast(p.onAccent, surface) : ensureContrast(p.body, surface);
  const accentOn = (bg: string) => (contrastRatio(p.accent, bg) >= AA_LARGE ? p.accent : ink);
  const accentText = onPhoto ? (contrastRatio(p.accent, '#101010') >= AA_LARGE ? p.accent : ink) : surfaceKind === 'accent' ? ink : accentOn(surface);
  const button = surfaceKind === 'accent' ? { fill: ink, label: surface } : { fill: p.accent, label: ensureContrast(p.onAccent, p.accent) };

  const elements: LayoutElement[] = [];
  const side = s.margin.side, inner = W - 2 * side;
  const centre = s.align === 'center';
  const x = centre ? W / 2 : side, anchor = centre ? 'middle' as const : undefined;
  const footerY = H - s.margin.bottom;
  const footerTop = footerY - s.footer.size - 40;

  // ---- background
  if (!onPhoto) elements.push({ id: 'base', kind: 'rect', x: 0, y: 0, width: W, height: H, fill: surface });
  if (onPhoto) {
    if (s.photo.gradient !== 'none') elements.push({ id: 'shade', kind: 'shade' });
    if (s.photo.overlayOpacity > 0) elements.push({ id: 'tint', kind: 'rect', x: 0, y: 0, width: W, height: H, fill: p.overlay, opacity: Math.min(0.9, s.photo.overlayOpacity) });
  } else if (s.decor === 'orbs') {
    elements.push({ id: 'orb-1', kind: 'circle', cx: 910, cy: 205, r: 270, fill: p.accent, opacity: 0.16 }, { id: 'orb-2', kind: 'circle', cx: 165, cy: H - 170, r: 340, fill: p.alt === surface ? p.accent : p.alt, opacity: 0.12 });
  } else if (s.decor === 'glow') {
    // stepped rings of the alt colour: reads as a soft radial gradient from the top-right corner
    elements.push(...[1700, 1450, 1200, 950, 700, 450].map((r, i) => ({ id: i < 2 ? `orb-${i + 1}` : `glow-${i + 1}`, kind: 'circle' as const, cx: 1080, cy: -120, r, fill: p.alt, opacity: 0.2 })));
  } else if (s.decor === 'frame') {
    elements.push({ id: 'orb-1', kind: 'rect', x: 36, y: 36, width: W - 72, height: H - 72, rx: 4, fill: ink, opacity: 0.08 }, { id: 'orb-2', kind: 'rect', x: 40, y: 40, width: W - 80, height: H - 80, rx: 2, fill: surface });
  }

  // ---- text block
  const caps = (t: string) => (s.caps ? t.toUpperCase() : t);
  const headline = caps(kind === 'quote' ? input.headline.replace(/^\s*[«"“„]\s*|\s*[»"”]\s*$/gu, '') : input.headline);
  const parts = kind === 'list' ? listItems(input.body) : input.body.trim() ? [input.body.trim()] : [];
  const kickerText = (input.kicker?.trim() || (kind === 'cover' ? input.brandName : '')).toUpperCase();
  const showKicker = s.kicker.show && Boolean(kickerText);
  const kickerGap = showKicker ? s.kicker.size + 30 + (s.kicker.pill ? 22 : 0) : 0;
  const quoteGap = kind === 'quote' ? 140 : 0;
  const cta = input.cta?.trim() ? (s.cta.caps ? input.cta.trim().toUpperCase() : input.cta.trim()) : '';
  const ctaGap = cta ? 120 : 0;
  const productTop = productCard ? Math.round(H * 0.5) : 0;
  const zoneTop = (productCard ? productTop : s.margin.top) + (kind === 'cover' || productCard ? 0 : 64);
  const fit = fitText(headline, parts, { width: inner, height: footerTop - zoneTop, fixed: kickerGap + quoteGap + ctaGap }, s);
  const bodyCount = fit.bodyLines.reduce((n, l) => n + l.length, 0);
  const listGap = Math.round(fit.bodySize * 0.6);
  const bodyBlock = bodyCount ? Math.round(fit.bodySize * 1.2) + (bodyCount - 1) * fit.bodyLH + (parts.length - 1) * listGap + fit.bodySize : 0;
  const titleBlock = Math.round(fit.titleSize * 0.82) + (fit.titleLines.length - 1) * fit.titleLH;
  const blockHeight = kickerGap + quoteGap + titleBlock + bodyBlock + ctaGap;
  const pos = productCard ? 'bottom' : s.position[kind];
  const top = pos === 'top' ? zoneTop : pos === 'center' ? Math.round(zoneTop + (footerTop - zoneTop - blockHeight) / 2) : footerTop - blockHeight;
  let y = top;

  if (productCard) {
    const title = input.product?.title?.trim(), price = input.product?.price?.trim();
    elements.push({ id: 'product-card', kind: 'product', x: side, y: s.margin.top, width: inner, height: Math.max(200, top - s.margin.top - 40), rx: 24, fill: '#FFFFFF', padding: 32, ...(title || price ? { infoHeight: 96 } : {}) });
    const lineY = top - 40 - 38;
    if (title) elements.push({ id: 'product-title', kind: 'text', text: title.length > 34 ? `${title.slice(0, 33).trimEnd()}…` : title, x: side + 40, y: lineY, fontSize: 30, weight: 600, fill: '#111111', wrapWidth: price ? inner - 320 : inner - 80, maxLines: 1, fontFamily: family(s.fonts.body) });
    if (price) elements.push({ id: 'product-price', kind: 'text', text: price, x: W - side - 40, y: lineY + 4, fontSize: 44, weight: 700, fill: contrastRatio(p.accent, '#FFFFFF') >= AA_LARGE ? p.accent : '#111111', anchor: 'end', maxLines: 1, fontFamily: family(s.fonts.heading) });
  }
  if (showKicker && s.kicker.pill) {
    const padX = 22, h = s.kicker.size + 22;
    const w = Math.min(inner, Math.round(approximateTextWidth(kickerText, s.kicker.size) * fontWidthFactor(s.fonts.body, true) + Array.from(kickerText).length * s.kicker.tracking + padX * 2));
    const left = centre ? Math.round(W / 2 - w / 2) : side;
    elements.push(
      { id: 'brand-bar', kind: 'rect', x: left, y, width: w, height: h, rx: Math.round(h / 2), fill: p.accent },
      { id: 'brand-name', kind: 'text', text: kickerText, x: left + Math.round(w / 2), y: y + Math.round(h / 2 + s.kicker.size * 0.36), fontSize: s.kicker.size, weight: 700, fill: ensureContrast(p.onAccent, p.accent), letterSpacing: s.kicker.tracking, anchor: 'middle', wrapWidth: inner, maxLines: 1, fontFamily: family(s.fonts.body) },
    );
    y += h + 30 - s.kicker.size;
    y += s.kicker.size;
  } else if (showKicker) {
    y += s.kicker.size;
    if (s.kicker.bar) {
      const barX = centre ? W / 2 - 22 : side;
      elements.push({ id: 'brand-bar', kind: 'rect', x: barX, y: centre ? y - s.kicker.size - 26 : y - Math.round(s.kicker.size * 0.45), width: 44, height: 6, rx: 2, fill: onPhoto ? accentText : accentOn(surface) });
    }
    elements.push({ id: 'brand-name', kind: 'text', text: kickerText, x: s.kicker.bar && !centre ? side + 60 : x, y, fontSize: s.kicker.size, weight: 700, fill: ink, opacity: 0.85, letterSpacing: s.kicker.tracking, wrapWidth: inner - 60, maxLines: 1, fontFamily: family(s.fonts.body), ...(anchor ? { anchor } : {}) });
    y += 30;
  }
  if (kind === 'quote') {
    elements.push({ id: 'quote-mark', kind: 'text', text: '“', x, y: y + 110, fontSize: 140, weight: 700, fill: accentText, fontFamily: family(s.fonts.heading), ...(anchor ? { anchor } : {}) });
    y += quoteGap;
  }
  y += Math.round(fit.titleSize * 0.82);
  elements.push({
    id: 'headline', kind: 'text', text: headline, x, y, fontSize: fit.titleSize, lineHeight: fit.titleLH, weight: s.headline.weight, fill: ink, letterSpacing: s.headline.tracking,
    wrapWidth: Math.floor(inner / fontWidthFactor(s.fonts.heading, s.caps)), maxLines: s.headline.maxLines, fontFamily: family(s.fonts.heading), ...(anchor ? { anchor } : {}),
    ...(input.accentWords?.length ? { accentWords: input.accentWords, accentFill: accentText } : {}),
  });
  y += (fit.titleLines.length - 1) * fit.titleLH;
  if (bodyCount) {
    y += Math.round(fit.bodySize * 1.2) + fit.bodySize;
    if (kind === 'list') {
      parts.forEach((item, i) => {
        const lines = fit.bodyLines[i]!;
        elements.push({ id: `bullet-${i + 1}`, kind: 'circle', cx: centre ? x - 20 : side + 10, cy: y - Math.round(fit.bodySize * 0.32), r: 8, fill: onPhoto ? accentText : accentOn(surface), ...(centre ? { hidden: true } : {}) });
        elements.push({ id: `item-${i + 1}`, kind: 'text', text: item, x: centre ? x : side + 44, y, fontSize: fit.bodySize, lineHeight: fit.bodyLH, weight: s.body.weight, fill: inkBody, wrapWidth: Math.floor((inner - 56) / fontWidthFactor(s.fonts.body, false)), maxLines: lines.length, fontFamily: family(s.fonts.body), ...(anchor ? { anchor } : {}) });
        y += (lines.length - 1) * fit.bodyLH + fit.bodyLH + listGap;
      });
      y -= fit.bodyLH + listGap;
    } else {
      elements.push({ id: 'body', kind: 'text', text: parts[0]!, x, y, fontSize: fit.bodySize, lineHeight: fit.bodyLH, weight: s.body.weight, fill: inkBody, wrapWidth: Math.floor(inner / fontWidthFactor(s.fonts.body, false)), maxLines: Math.max(fit.bodyLines[0]!.length, 1), fontFamily: family(s.fonts.body), ...(anchor ? { anchor } : {}) });
      y += (fit.bodyLines[0]!.length - 1) * fit.bodyLH;
    }
  }
  if (cta) {
    const top2 = y + 40;
    const textWidth = Array.from(cta).length * (30 * 0.66 + 1.5);
    const width = Math.min(inner, Math.max(220, Math.round(textWidth) + 88));
    const left = centre ? Math.round(W / 2 - width / 2) : side;
    elements.push(
      { id: 'cta-button', kind: 'rect', x: left, y: top2, width, height: 76, rx: s.cta.shape === 'pill' ? 38 : 6, fill: button.fill },
      { id: 'cta-label', kind: 'text', text: cta, x: left + Math.round(width / 2), y: top2 + 49, fontSize: 30, weight: 700, fill: button.label, letterSpacing: s.cta.caps ? 1.5 : 0, anchor: 'middle', wrapWidth: inner, maxLines: 1, fontFamily: family(s.fonts.body) },
    );
  }
  if (s.decor === 'rule' && !onPhoto) elements.push({ id: 'rule', kind: 'rect', x: side, y: footerY - s.footer.size - 28, width: inner, height: 2, fill: ink, opacity: 0.18 });

  if (s.mark && s.mark.position !== 'none' && s.mark.text.trim()) {
    const mx = s.mark.position === 'top-center' ? W / 2 : side;
    elements.push({ id: 'brand-mark', kind: 'text', text: s.mark.text, x: mx, y: geo.stories ? geo.safeTop + s.mark.size + 6 : Math.max(76, Math.round(s.margin.top * 0.62)), fontSize: s.mark.size, weight: 700, fill: ink, opacity: 0.92, letterSpacing: 4, maxLines: 1, fontFamily: family(s.fonts.heading), ...(s.mark.position === 'top-center' ? { anchor: 'middle' as const } : {}) });
  }

  // ---- footer: counter / contacts left, handle or logo right
  const last = input.index === input.total - 1;
  const contact = last ? [input.site?.trim(), input.address?.trim()].filter(Boolean).join('  ·  ') : '';
  const fs = s.footer.size;
  const right = input.logoAssetId && s.footer.logo !== 'none' ? 'logo' : s.footer.handle && input.handle ? 'handle' : 'name';
  const contactMax = Math.floor((inner - 300) / (approximateTextWidth('a', fs) * fontWidthFactor(s.fonts.body, false)));
  elements.push(
    { id: 'counter', kind: 'text', text: `${String(input.index + 1).padStart(2, '0')} / ${String(input.total).padStart(2, '0')}`, x: side, y: footerY, fontSize: fs, weight: 600, fill: ink, opacity: 0.6, letterSpacing: 1, fontFamily: family(s.fonts.body), ...(!s.footer.counter || contact ? { hidden: true } : {}) },
    ...(contact ? [{ id: 'brand-address', kind: 'text' as const, text: contact.length > contactMax ? `${contact.slice(0, contactMax - 1).trimEnd()}…` : contact, x: side, y: footerY, fontSize: fs, weight: 600, fill: ink, opacity: 0.75, maxLines: 1, wrapWidth: inner - 300, fontFamily: family(s.fonts.body) }] : []),
    { id: 'brand-footer', kind: 'text', text: right === 'handle' ? input.handle! : input.brandName, x: W - side, y: footerY, fontSize: fs, weight: 700, fill: ink, opacity: 0.8, anchor: 'end', fontFamily: family(s.fonts.body), ...(right === 'logo' ? { hidden: true } : {}) },
    ...(right === 'logo' ? [{ id: 'logo', kind: 'logo' as const, assetId: input.logoAssetId!, x: s.footer.logo === 'start' ? side : W - side - 300, y: footerY - fs - 6, width: 300, height: fs + 22, align: s.footer.logo === 'start' ? 'start' as const : 'end' as const }] : []),
  );
  return slideLayout.parse({ version: 1, ...(geo.format !== '4:5' ? { canvas: { width: 1080 as const, height: H as 1080 | 1920 } } : {}), background: { zoom: 1, focusX: 0.5, focusY: 0.5 }, elements });
}
