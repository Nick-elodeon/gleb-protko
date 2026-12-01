import { approximateTextWidth, canvasFormatOf, CANVAS_FORMATS, wrapLines, type FontResolver, type LayoutElement, type QaRole, type BlendMode, type SlideLayout, type DefaultLayoutInput } from '../../carousel-layout';
import { bundledFont, primaryFamily, uploadedFontAssetId } from '../../carousel-fonts';
import { COPY_OVERFLOW, capHeight, ellipsize, measureOf, slideKind, type Fitted } from '../common';
import type { SlideKind } from '../ids';
import { geoOf, type Geo } from '../geometry';
import { bestTextOn, contrastRatio } from '../../carousel-theme';
import { paletteFor, type Ground, type Palette } from './colors';
import { Rng, seedNumber } from './seed';
import type { Shape } from './shapes';
import { faceOf } from './typefaces';
import type { Dna } from './types';

export const W = 1080;
export const META_Y = 1246;
export const TEXT_BOTTOM = 1170;

export type Variant = 'hero' | 'bodyA' | 'bodyB' | 'closing';
export type Box = { x: number; y: number; width: number; height: number };
type Rotate = { deg: number; cx: number; cy: number };

export type TextSpec = {
  size: number; weight?: 400 | 700; fill: string; family?: string; ls?: number; anchor?: 'start' | 'middle' | 'end'; wrap?: number; maxLines?: number; lh?: number;
  opacity?: number; rotate?: Rotate; hidden?: boolean; qa?: QaRole; hollow?: boolean; stroke?: string; strokeWidth?: number;
  accentWords?: string[]; accentFill?: string; accentStyle?: 'color' | 'highlight' | 'underline' | 'squiggle'; accentInk?: string;
};

export type PathSpec = { fill?: string; fill2?: string; angle?: number; stroke?: string; strokeWidth?: number; dash?: number[]; cap?: 'butt' | 'round' | 'square'; evenodd?: boolean; opacity?: number; rotate?: Rotate; blend?: BlendMode; qa?: QaRole; hidden?: boolean };

const r1 = (value: number) => Math.round(value * 10) / 10;

/** A fitted text: the size, line height, wrapped lines and the width the lines were wrapped at. */
export type Fit = Fitted & { wrap: number };

export type FitRequest = { text: string; family: string; weight: number; from: number; to: number; step?: number; lh: number; trackPct: number; wrap: number; maxLines: number; /** Break at the longest word instead of the full width: one short word per line. */ stacked?: boolean };

const NBSP = '\u00A0';
/**
 * Keeps small words with their neighbours so a line never ends on «и», «в», «a», «ar» or starts with a dash, and a number stays with its unit
 * («3 причины», «14 месяцев», «40 Вт»). Joined with a no-break space; only for tokens up to 12 letters in total, so a narrow column can still break.
 */
export function glueWords(text: string): string {
  const tokens = text.trim().split(/[^\S\u00A0]+/u).filter(Boolean);
  const letters = (value: string) => value.replace(/[^\p{L}\p{N}]/gu, '');
  const dash = (value: string) => /^[—–-]$/u.test(value);
  // From the right: a number binds to its unit first, then a small word binds to the group after it («за 14 месяцев»).
  const out: string[] = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i], next = out[0];
    const small = DANGLING.has(letters(token).toLowerCase()) && letters(token).length <= 3;
    const number = /^\d[\d.,]*%?$/u.test(token);
    if (next && (small || number) && !dash(next) && token.length + next.length + 1 <= 14 && (!number || letters(next.split(NBSP)[0]).length <= (letters(token).length <= 2 ? 12 : 8))) out[0] = `${token}${NBSP}${next}`;
    else out.unshift(token);
  }
  // A dash never opens a line.
  for (let i = 1; i < out.length; i++) if (dash(out[i])) { out[i - 1] = `${out[i - 1]}${NBSP}${out[i]}`; out.splice(i, 1); i--; }
  return out.join(' ');
}

const DANGLING = new Set(['в', 'к', 'с', 'у', 'о', 'и', 'а', 'я', 'на', 'по', 'за', 'до', 'от', 'из', 'во', 'ко', 'со', 'об', 'не', 'но', 'же', 'бы', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'by', 'or', 'is', 'ar', 'uz', 'no', 'un', 'ir', 'pie', 'par', 'uz']);
const words = (line: string) => line.trim().split(/\s+/u).filter(Boolean);
/** A line break after a function word, or a last line that is one very short word. */
export function hasOrphan(lines: string[]) {
  if (lines.length < 2) return false;
  const last = words(lines[lines.length - 1]);
  if (last.length === 1 && last[0].replace(/[^\p{L}\p{N}]/gu, '').length <= 3 && words(lines[lines.length - 2]).length >= 2) return true;
  return lines.slice(0, -1).some(line => { const w = words(line); return w.length >= 2 && DANGLING.has(w[w.length - 1].toLowerCase().replace(/[^\p{L}]/gu, '')); });
}

/** Line height: a comma or colon that ends a line must not touch the accent mark of a capital (Й, Ё, Ā, Š) on the line below. */
function leadingFor(lines: string[], size: number, ratio: number) {
  const base = Math.round(size * ratio);
  const marked = lines.some((line, i) => i < lines.length - 1 && /[,;:]$/u.test(line.trim()) && /[ЙЁĀČĒĢĪĶĻŅŠŪŽÄÖÜ]/u.test(lines[i + 1]));
  // Upper-case Д, Ц, Щ hang below the baseline into the capitals of the next line.
  const hanging = lines.some((line, i) => i < lines.length - 1 && /[ДЦЩ]/u.test(line));
  return Math.max(base, marked ? Math.round(size * 1.08) : 0, hanging ? Math.round(size * 1.02) : 0);
}

/** Fitted lines at the first size (largest first) for which `accept` holds; letter spacing scales with the size. */
export function fitLadder(fonts: FontResolver | undefined, spec: FitRequest): Fit[] {
  const out: Fit[] = [];
  for (let size = spec.from; size >= spec.to; size -= spec.step ?? 4) {
    const ls = r1(spec.trackPct * size / 100);
    try {
      const measure = measureOf(fonts, spec.family, spec.weight, size, ls);
      let wrap = spec.wrap;
      if (spec.stacked) {
        const widest = Math.max(0, ...spec.text.split(/[^\S\u00A0]+/u).filter(Boolean).map(word => measure(word)));
        wrap = Math.min(spec.wrap, Math.ceil(widest * 1.04));
      }
      let lines = wrapLines(spec.text, size, wrap, measure);
      // A line that ends on a one- or two-letter function word, or a last line that is a lone short word, reads badly: try slightly narrower columns of the same line count.
      if (!spec.stacked && hasOrphan(lines)) {
        for (const ratio of [0.95, 0.9, 0.85, 0.8, 0.75]) {
          const narrower = Math.max(Math.ceil(Math.max(0, ...spec.text.split(/[^\S\u00A0]+/u).filter(Boolean).map(word => measure(word))) * 1.02), Math.floor(spec.wrap * ratio));
          try {
            const retry = wrapLines(spec.text, size, narrower, measure);
            if (retry.length <= Math.min(spec.maxLines, lines.length + 1) && !hasOrphan(retry)) { lines = retry; wrap = narrower; break; }
          } catch { /* the narrower column cannot take a word */ }
        }
      }
      if (lines.length <= spec.maxLines) out.push({ size, lh: leadingFor(lines, size, spec.lh), lines: lines.length ? lines : [''], wrap });
    } catch { /* a word is wider than the line at this size: smaller sizes may still fit */ }
  }
  return out;
}

export class Frame {
  readonly els: LayoutElement[] = [];
  readonly H: number;
  /** Vertical geometry of the canvas format (4:5 unless the input asks for 1:1 or 9:16). */
  readonly geo: Geo;
  readonly M: number;
  readonly kind: SlideKind;
  readonly variant: Variant;
  readonly index: number;
  readonly total: number;
  readonly cover: boolean;
  readonly last: boolean;
  readonly pal: Palette;
  readonly rng: Rng;
  /** Brand-level randomness: the same on every slide, so shapes stay recognisable across a carousel. */
  readonly brng: Rng;
  readonly headFamily: string;
  readonly bodyFamily: string;
  readonly accentFamily: string | undefined;
  readonly headWeight: 400 | 700;
  readonly fonts: FontResolver | undefined;
  readonly caps: boolean;
  readonly headText: string;
  /** The body copy with small words glued to their neighbours (see glueWords). */
  readonly bodyText: string;
  readonly cta: string | undefined;
  readonly contact: string;
  readonly alt: boolean;
  /** Ground the slide's main surface uses. */
  g: Ground;
  /** Headline of the slide begins with a number: it can be the focal numeral. */
  readonly numeral: string | undefined;
  readonly safeMode: boolean;
  /** Extra room kept under the Stories bar for the name ribbon. */
  readonly ribbon: number;
  /** Top of the content zone (below the header row) and its bottom. */
  top: number;
  bottom: number;
  private used = new Set<string>();

  constructor(readonly dna: Dna, readonly input: DefaultLayoutInput, options: { safe?: boolean; height?: number } = {}) {
    this.geo = geoOf(options.height ? canvasFormatOf({ width: 1080, height: options.height }) : input.format);
    this.H = this.geo.height;
    this.M = dna.composition.margin;
    this.kind = slideKind(input);
    this.index = input.index;
    this.total = input.total;
    this.cover = input.total === 1 || input.index === 0;
    this.last = input.total > 1 && input.index === input.total - 1;
    this.safeMode = Boolean(options.safe);
    this.fonts = input.fonts;
    this.pal = paletteFor(input.colors, dna.color, input.themeTone);
    this.rng = new Rng(seedNumber(`${dna.seed}:${input.index}`));
    this.brng = new Rng(seedNumber(dna.seed));
    this.variant = this.cover ? 'hero' : this.last ? 'closing' : this.pickBody();
    this.alt = this.pickAlt();
    this.g = this.groundFor();
    // The name ribbon of a Stories canvas takes the first lines under the app bar: the header and the content start below it.
    this.ribbon = this.geo.stories && dna.signature === 'name-ticker' ? 70 : 0;
    this.top = this.geo.ty(this.M + 92) + this.ribbon;
    this.bottom = this.geo.by(TEXT_BOTTOM);
    const caseMode = dna.type.case;
    this.caps = caseMode === 'upper';
    this.headText = glueWords(caseMode === 'upper' ? input.headline.toUpperCase() : caseMode === 'lower' ? input.headline.toLowerCase() : input.headline);
    this.bodyText = glueWords(input.body ?? '');
    this.cta = input.cta?.trim() ? (dna.type.case === 'sentence' ? input.cta.trim() : input.cta.trim().toUpperCase()) : undefined;
    this.contact = this.last ? [input.site?.trim().toUpperCase(), input.address?.trim()].filter(Boolean).join('  ·  ') : '';
    const brandHead = this.brandFont(input.headingFont, 700), brandBody = this.brandFont(input.bodyFont, 400);
    const headFace = faceOf(dna.type.heading.family);
    this.headFamily = brandHead ?? (headFace?.css ?? `${dna.type.heading.family}, sans-serif`);
    this.headWeight = brandHead ? 700 : dna.type.heading.weight;
    const bodyFace = faceOf(dna.type.body.family);
    this.bodyFamily = brandBody ?? (bodyFace?.css ?? `${dna.type.body.family}, sans-serif`);
    const accent = dna.type.accent ? faceOf(dna.type.accent.family) : undefined;
    this.accentFamily = accent?.css;
    const lead = /^\s*(\d{1,3})(?![\d])/u.exec(input.headline);
    this.numeral = lead ? lead[1] : undefined;
  }

  private brandFont(font: string | undefined, weight: number) {
    const name = primaryFamily(font)?.toLowerCase();
    // GP: the brand kit is the source of fonts — any bundled family or the brand's own uploaded font wins over the look's own faces.
    const distinctive = Boolean(font && name && (uploadedFontAssetId(font) || bundledFont(font)));
    return distinctive && (!this.input.fonts || this.input.fonts(font, weight)) ? `${font}, sans-serif` : undefined;
  }

  private pickBody(): Variant {
    const { rhythm } = this.dna.composition;
    const prefersB = /comparison|product-detail/u.test(this.input.role);
    if (rhythm === 'steady') return prefersB ? 'bodyB' : 'bodyA';
    return prefersB || this.index % 2 === 0 ? 'bodyB' : 'bodyA';
  }

  private pickAlt(): boolean {
    const { rhythm } = this.dna.composition, every = this.dna.color.invertEvery;
    if (this.cover) return false;
    if (every) return this.index % every === every - 1;
    if (rhythm === 'checker') return this.index % 2 === 1;
    if (rhythm === 'alternate') return this.variant === 'bodyB';
    return false;
  }

  /** The ground of the main surface for this slide: alternate surfaces on inverted slides, the signal field on a crescendo closing slide. */
  private groundFor(): Ground {
    if (this.last && this.dna.composition.rhythm === 'crescendo') return this.pal.field;
    return this.alt ? this.pal.b : this.pal.a;
  }

  /** Whether photo pixels sit under the layout (kind P). */
  get photo() { return this.kind === 'P'; }
  get product() { return this.kind === 'C'; }
  get width() { return W - 2 * this.M; }
  /** Baseline of the footer row (counter, contact line, brand name). */
  get metaY() { return this.geo.by(META_Y); }
  /** Baseline of the header row (kicker, brand name). */
  get headerY() { return this.geo.ty(this.M + 26) + this.ribbon; }
  /** Bottom of the area pictures and plates may fill (just under the text bottom). */
  get windowBottom() { return this.geo.by(1190); }

  // ---- element writers ------------------------------------------------------------------------------------------------------------

  /** Forget the ids used so far (after a failed attempt discards its elements). */
  resetIds() { this.used = new Set(this.els.map(element => element.id)); }

  private unique(id: string) {
    let name = id, n = 2;
    while (this.used.has(name)) name = `${id}-${n++}`;
    this.used.add(name);
    return name;
  }

  rect(id: string, x: number, y: number, width: number, height: number, fill: string, o: { rx?: number; opacity?: number; rotate?: Rotate; blend?: BlendMode; qa?: QaRole; hidden?: boolean } = {}) {
    this.els.push({ id: this.unique(id), kind: 'rect', x: r1(x), y: r1(y), width: r1(Math.max(0, width)), height: r1(Math.max(0, height)), fill, ...(o.rx ? { rx: r1(o.rx) } : {}), ...(o.opacity !== undefined ? { opacity: o.opacity } : {}), ...(o.rotate ? { rotate: o.rotate } : {}), ...(o.blend ? { blend: o.blend } : {}), ...(o.qa ? { qa: o.qa } : {}), ...(o.hidden ? { hidden: true } : {}) });
  }

  circle(id: string, cx: number, cy: number, r: number, fill: string, o: { opacity?: number; blend?: BlendMode; qa?: QaRole } = {}) {
    this.els.push({ id: this.unique(id), kind: 'circle', cx: r1(cx), cy: r1(cy), r: r1(r), fill, ...(o.opacity !== undefined ? { opacity: o.opacity } : {}), ...(o.blend ? { blend: o.blend } : {}), ...(o.qa ? { qa: o.qa } : {}) });
  }

  gradient(id: string, x: number, y: number, width: number, height: number, fill: string, from: number, to: number, direction: 'down' | 'up' | 'left' | 'right' | 'radial', o: { blend?: BlendMode; opacity?: number } = {}) {
    this.els.push({ id: this.unique(id), kind: 'gradient', x: r1(x), y: r1(y), width: r1(width), height: r1(height), fill, from, to, direction, ...(o.blend ? { blend: o.blend } : {}), ...(o.opacity !== undefined ? { opacity: o.opacity } : {}) });
  }

  path(id: string, shape: Shape, x: number, y: number, o: PathSpec) {
    this.els.push({
      id: this.unique(id), kind: 'path', d: shape.d, x: r1(x), y: r1(y), width: r1(shape.width), height: r1(shape.height),
      ...(o.fill ? { fill: o.fill } : {}), ...(o.fill2 ? { fill2: o.fill2, angle: o.angle ?? 90 } : {}),
      ...(o.stroke && o.strokeWidth ? { stroke: o.stroke, strokeWidth: o.strokeWidth } : {}), ...(o.dash ? { dash: o.dash } : {}), ...(o.cap ? { cap: o.cap } : {}),
      ...(o.evenodd ? { evenodd: true } : {}), ...(o.opacity !== undefined ? { opacity: o.opacity } : {}), ...(o.rotate ? { rotate: o.rotate } : {}), ...(o.blend ? { blend: o.blend } : {}),
      ...(o.qa ? { qa: o.qa } : {}), ...(o.hidden ? { hidden: true } : {}),
    });
  }

  pattern(id: string, style: 'dots' | 'lines' | 'grid' | 'cross' | 'checks' | 'grain', box: Box, fill: string, size: number, o: { weight?: number; angle?: number; seed?: number; opacity?: number; blend?: BlendMode; rx?: number } = {}) {
    this.els.push({ id: this.unique(id), kind: 'pattern', style, x: r1(box.x), y: r1(box.y), width: r1(box.width), height: r1(box.height), fill, size, ...(o.weight ? { weight: o.weight } : {}), ...(o.angle ? { angle: o.angle } : {}), ...(o.seed !== undefined ? { seed: o.seed } : {}), ...(o.opacity !== undefined ? { opacity: o.opacity } : {}), ...(o.blend ? { blend: o.blend } : {}), ...(o.rx ? { rx: o.rx } : {}), qa: 'decor' });
  }

  text(id: string, text: string, x: number, y: number, o: TextSpec) {
    // Outlined glyphs that overlap each other merge into one blob: hollow type is never tracked tighter than its natural spacing (the echo of a headline follows the headline).
    if (o.hollow && id !== 'deco-echo' && (o.ls ?? 0) < 0) o = { ...o, ls: Math.round(o.size * 0.01 * 10) / 10 };
    this.els.push({
      id: this.unique(id), kind: 'text', text, x: r1(x), y: r1(y), fontSize: o.size, weight: o.weight ?? 700, fill: o.fill,
      ...(o.lh ? { lineHeight: o.lh } : {}), ...(o.opacity !== undefined ? { opacity: o.opacity } : {}), ...(o.ls !== undefined ? { letterSpacing: o.ls } : {}),
      ...(o.anchor && o.anchor !== 'start' ? { anchor: o.anchor } : {}), ...(o.wrap ? { wrapWidth: Math.round(o.wrap) } : {}), ...(o.maxLines ? { maxLines: o.maxLines } : {}),
      ...(o.family ? { fontFamily: o.family } : {}),
      ...(o.accentWords?.length && o.accentFill ? { accentWords: o.accentWords, accentFill: o.accentFill, ...(o.accentStyle && o.accentStyle !== 'color' ? { accentStyle: o.accentStyle } : {}), ...(o.accentInk ? { accentInk: o.accentInk } : {}) } : {}),
      ...(o.hollow ? { hollow: true } : {}), ...(o.stroke ? { stroke: o.stroke, ...(o.strokeWidth ? { strokeWidth: o.strokeWidth } : {}) } : {}),
      ...(o.rotate ? { rotate: o.rotate } : {}), ...(o.hidden ? { hidden: true } : {}), ...(o.qa ? { qa: o.qa } : {}),
    } as LayoutElement);
  }

  logoEl(box: Box, align: 'start' | 'end') {
    if (!this.input.logoAssetId) return;
    this.els.push({ id: 'logo', kind: 'logo', assetId: this.input.logoAssetId, x: r1(box.x), y: r1(box.y), width: r1(box.width), height: r1(box.height), align });
    this.used.add('logo');
  }

  productCard(box: Box, rx: number, fill = '#FFFFFF') {
    const title = this.input.product?.title?.trim(), price = this.input.product?.price?.trim();
    const info = title || price ? 104 : 0;
    this.els.push({ id: 'product-card', kind: 'product', x: r1(box.x), y: r1(box.y), width: r1(box.width), height: r1(box.height), rx: Math.min(rx, 80), fill, padding: 36, ...(info ? { infoHeight: info } : {}) });
    this.used.add('product-card');
    const lineY = box.y + box.height - 42, right = box.x + box.width - 40;
    const inner = box.width - 80;
    let priceSize = 44;
    if (price) { const m = measureOf(this.fonts, this.headFamily, 700, 44, 0); const w = m(price); if (w > inner) priceSize = Math.max(24, Math.floor(44 * inner / w)); }
    const priceW = price ? measureOf(this.fonts, this.headFamily, 700, priceSize, 0)(price) + 28 : 0;
    const stacked = Boolean(title && price) && inner - priceW < 170;
    const titleRoom = stacked ? inner : Math.max(120, inner - priceW);
    const titleSize = stacked ? 24 : 30;
    if (title) this.text('product-title', ellipsize(title, titleRoom, measureOf(this.fonts, this.bodyFamily, 700, titleSize, 0)), box.x + 40, stacked ? lineY - priceSize - 8 : lineY, { size: titleSize, fill: '#111111', family: this.bodyFamily, wrap: Math.round(titleRoom) + 8, maxLines: 1 });
    if (price) this.text('product-price', price, stacked ? box.x + 40 : right, lineY + 2, { size: priceSize, fill: contrastRatio(this.pal.deep, fill) >= 4.6 ? this.pal.deep : '#111111', anchor: stacked ? 'start' : 'end', family: this.headFamily, maxLines: 1 });
  }

  // ---- text measure and fit -------------------------------------------------------------------------------------------------------

  /** A family fit for large numerals: old-style figures (they look like letters at poster size) fall back to a lining sans. */
  lining(css: string) {
    const name = css.split(',')[0].replace(/['"]/gu, '').trim();
    return faceOf(name)?.oldstyle ? 'Montserrat, sans-serif' : css;
  }

  measure(family: string, weight: number, size: number, ls: number) { return measureOf(this.fonts, family, weight, size, ls); }

  /** Headline sizes by class, the largest the archetype allows first. */
  headRange(limit: { display: number; large: number; medium: number }, floor = 48): { from: number; to: number } {
    const from = limit[this.dna.type.headlineClass];
    return { from, to: Math.min(from, floor) };
  }

  /**
   * Line height of the headline: the DNA's leading, opened up for wide display faces whose tall capitals touch at tight leading.
   */
  headLeading(text: string) {
    const lh = this.dna.type.leading;
    if (this.dna.type.case !== 'upper') return lh;
    const face = faceOf(this.dna.type.heading.family);
    const wide = face?.width === 'wide';
    // Their Д, Ц, Щ also hang deeper than in narrow faces.
    return Math.max(lh, wide ? (/[ДЦЩ]/u.test(text.toUpperCase()) ? 1.14 : 1.02) : lh);
  }

  headFits(wrap: number, maxLines: number, from: number, to = 48, o: { text?: string; stacked?: boolean } = {}) {
    const run = (stacked: boolean) => fitLadder(this.fonts, { text: o.text ?? this.headText, family: this.headFamily, weight: this.headWeight, from, to, lh: this.headLeading(o.text ?? this.headText), trackPct: this.dna.type.tracking, wrap, maxLines, stacked });
    const stacked = o.stacked ?? this.dna.composition.textShape === 'stacked';
    // A headline with too many words to stack one per line falls back to ordinary wrapping.
    const fits = run(stacked);
    return fits.length || !stacked ? fits : run(false);
  }

  bodyFits(wrap: number, maxLines: number, from = 34, to = 26, text = this.bodyText) {
    return text.trim() ? fitLadder(this.fonts, { text, family: this.bodyFamily, weight: 400, from, to, step: 2, lh: 1.42, trackPct: 0, wrap, maxLines }) : [];
  }

  /** The first (headline, body) pair, largest sizes first, for which `accept` holds. Throws the shared overflow error otherwise. */
  fitPair(heads: Fit[], bodies: Fit[], accept: (head: Fit, body: Fit | undefined) => boolean): { head: Fit; body: Fit | undefined } {
    const hasBody = this.input.body.trim().length > 0;
    const bs: Array<Fit | undefined> = hasBody ? bodies : [undefined];
    const pairs: Array<[number, number]> = [];
    heads.forEach((_, hi) => bs.forEach((__, bi) => pairs.push([hi, bi])));
    // Shrink the body first (it is the cheaper loss), then the headline; keep both as large as the room allows.
    pairs.sort((a, b) => (a[0] * 2 + a[1]) - (b[0] * 2 + b[1]) || a[0] - b[0]);
    for (const [hi, bi] of pairs) { const head = heads[hi], body = bs[bi]; if (head && (!hasBody || body) && accept(head, body)) return { head, body }; }
    throw new Error(COPY_OVERFLOW);
  }

  headLs(size: number) { return r1(this.dna.type.tracking * size / 100); }

  /** Where the first baseline sits for a block whose cap-top is at `top`. */
  baselineFor(top: number, size: number) { return top + capHeight(size); }

  // ---- headline and body emitters ---------------------------------------------------------------------------------------------------

  /** Large text only needs 3:1, but texture and blobs sit under it: keep a margin, else take the AA accent. */
  bigAccent(g: Ground) { return contrastRatio(g.accent, g.bg) >= 4 ? g.accent : g.accentAA; }

  addHeadline(fit: Fit, x: number, y: number, o: { fill?: string; anchor?: 'start' | 'middle' | 'end'; wrap: number; maxLines?: number; ground?: Ground; accentFill?: string; hollow?: boolean; stroke?: string; opacity?: number }) {
    const g = o.ground ?? this.g;
    const style = this.dna.type.accentStyle;
    const words = this.input.accentWords?.filter(Boolean);
    const marker = style === 'highlight' || style === 'underline' || style === 'squiggle';
    const flatMarker = style === 'highlight' && contrastRatio(this.pal.marker, g.bg) < 1.6;
    const markerFill = o.accentFill ?? (style === 'highlight' ? (flatMarker ? g.ink : this.pal.marker) : this.headWeight < 600 ? g.accentAA : this.bigAccent(g));
    this.text('headline', this.headText, x, y, {
      size: fit.size, lh: fit.lh, weight: this.headWeight, fill: o.fill ?? g.ink, family: this.headFamily, ls: this.headLs(fit.size),
      anchor: o.anchor, wrap: o.wrap, maxLines: o.maxLines ?? 6, qa: 'text-headline', opacity: o.opacity, hollow: o.hollow, stroke: o.stroke,
      accentWords: words, accentFill: marker ? markerFill : (o.accentFill ?? (this.headWeight < 600 ? g.accentAA : this.bigAccent(g))), accentStyle: style, accentInk: style === 'highlight' ? bestTextOn(markerFill) : undefined,
    });
  }

  addBody(fit: Fit, x: number, y: number, o: { fill?: string; anchor?: 'start' | 'middle' | 'end'; wrap: number; maxLines?: number; opacity?: number }) {
    this.text('body', this.bodyText, x, y, { size: fit.size, lh: fit.lh, weight: 400, fill: o.fill ?? this.g.inkSoft, family: this.bodyFamily, ls: 0, anchor: o.anchor, wrap: o.wrap, maxLines: o.maxLines ?? 6, qa: 'text-body', opacity: o.opacity });
  }

  /** The small line above the headline (kicker or brand name). */
  kickerText() { return (this.input.kicker?.trim() || this.input.brandName).toUpperCase(); }

  layout(background: { zoom: number; focusX: number; focusY: number } = { zoom: 1, focusX: 0.5, focusY: 0.5 }): SlideLayout {
    return { version: 1, ...(this.H !== CANVAS_FORMATS['4:5'].height ? { canvas: { width: 1080 as const, height: this.H as 1350 | 1080 | 1920 } } : {}), background, elements: this.els };
  }
}

export function relLum(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export { approximateTextWidth };
