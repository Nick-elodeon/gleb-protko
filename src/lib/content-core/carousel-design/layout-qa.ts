import { z } from 'zod';
import { approximateTextWidth, canvasOf, slideLayout, wrapLines, type CanvasSize, type FontResolver, type LayoutElement, type QaRole, type SlideLayout } from '../carousel-layout';
import { placedPolygons } from '../carousel-path';
import { contrastIssues } from './contrast';

/**
 * Deterministic layout QA for generated slides: finds copy that runs under a button, arrow, logo, badge or counter,
 * over other copy, out of its card, off the canvas or past its line limit, and repairs it with a short, bounded
 * ladder of fixes (reserve the obstacle's column, shrink, move, drop a decorative obstacle).
 * Pure and synchronous; it measures with the same glyph fonts the renderer uses (fallback: approximateTextWidth).
 */

type TextElement = Extract<LayoutElement, { kind: 'text' }>;
export type Rect = { x0: number; y0: number; x1: number; y1: number };
type Pt = { x: number; y: number };
/** `rect` is the axis-aligned bounds; `poly` (corners) and `circle` are the exact outline when it differs from the bounds. */
type Shape = { rect: Rect; poly?: Pt[]; circle?: { cx: number; cy: number; r: number } };

export type QaCode = 'word-too-wide' | 'overflow-lines' | 'outside-canvas' | 'outside-safe' | 'outside-container' | 'text-obstacle' | 'text-text' | 'contrast';
export type QaIssue = { code: QaCode; severity: 'error' | 'warn'; id: string; other?: string; detail: string };
export type QaAction = 'narrow' | 'shrink' | 'relocate' | 'drop-obstacle' | 'truncate-word';
export type QaFix = { step: number; action: QaAction; id: string; detail: string };
export type LayoutQaReport = { ok: boolean; issues: QaIssue[]; fixes: QaFix[]; initialIssues: number; steps: number };

export type SafeArea = { top: number; right: number; bottom: number; left: number };
export type QaOptions = {
  fonts?: FontResolver;
  /** Minimum clear space between copy and a button, arrow, logo, badge or product card. */
  minGap?: number;
  /** Minimum clear space between two pieces of text. */
  textGap?: number;
  safe?: SafeArea;
  /** Padding copy keeps from the card or panel it sits on. */
  containerPad?: number;
  /** Run the contrast gate too (warnings only: contrast cannot be fixed by moving things). */
  contrast?: boolean;
};

export const QA_MIN_GAP = 16;
export const QA_TEXT_GAP = 4;
export const QA_MAX_STEPS = 6;
/** Smallest sizes the fixer may shrink to, per role. */
export const QA_MIN_FONT = { 'text-headline': 44, 'text-body': 24 } as const;

const ASCENT = 0.8;
const DESCENT = 0.22;

/** 48 px margins on every canvas; stories (9:16) also keep clear of the app's top and bottom bars. */
export function defaultSafeArea(size: CanvasSize): SafeArea {
  return size.height / size.width > 1.6 ? { top: 250, right: 48, bottom: 250, left: 48 } : { top: 48, right: 48, bottom: 48, left: 48 };
}

/** What an element is for. Explicit `qa` wins; otherwise it follows the id conventions of the design templates. */
export function roleOf(element: LayoutElement): QaRole {
  if (element.qa) return element.qa;
  const id = element.id;
  switch (element.kind) {
    case 'text':
      if (id === 'headline') return 'text-headline';
      if (id === 'body') return 'text-body';
      if (id === 'counter' || id === 'brand-address' || id === 'brand-footer') return 'text-meta';
      if (element.fontSize >= 120 || (element.opacity !== undefined && element.opacity <= 0.3)) return 'decor';
      return 'text-label';
    case 'logo': case 'product': return 'obstacle';
    case 'shade': case 'gradient': case 'image': return 'decor';
    default:
      if (/^(deco-next|cta-button|deco-chip|deco-tab|deco-sticker|price-tag)/u.test(id)) return 'obstacle';
      if (element.kind === 'rect' && /^(panel-|bg-panel)/u.test(id)) return 'container';
      return 'decor';
  }
}

const isCopy = (role: QaRole) => role === 'text-headline' || role === 'text-body';

/** Big, visible decorative type (a numeral, an initial, outlined or solid) is an obstacle for every other text; faint ghosts sit behind copy on purpose. */
export function isBoldDecor(element: LayoutElement) {
  // Numerals and initials only (a quote mark or the echo of a headline has no cap-height box, and the echo overlaps its headline by design).
  return element.kind === 'text' && !element.hidden && roleOf(element) === 'decor' && element.id !== 'deco-echo' && /^[\p{L}\p{N}\s/.,-]{1,7}$/u.test(element.text)
    && (element.fontSize >= 120 || (Boolean(element.hollow) && element.fontSize >= 80)) && (element.opacity ?? 1) > 0.4;
}

/** The ink boxes of a decorative numeral or initial: cap height above the baseline (digits and capitals have no descender), not the full ascent-descent line box. */
function decorShapes(element: TextElement, fonts?: FontResolver): Shape[] {
  const geometry = textGeometry(element, fonts);
  if (geometry.error || element.rotate) return geometry.shapes;
  return geometry.rects.map(rect => { const baseline = rect.y1 - element.fontSize * DESCENT; return { rect: { x0: rect.x0, x1: rect.x1, y0: baseline - element.fontSize * 0.74, y1: baseline + element.fontSize * 0.03 } }; });
}

function measureOf(element: TextElement, fonts?: FontResolver) {
  const font = fonts?.(element.fontFamily, element.weight);
  const spacing = element.letterSpacing ?? 0;
  return font ? (value: string) => font.measure(value, element.fontSize, spacing) : (value: string) => approximateTextWidth(value, element.fontSize);
}

const lineHeightOf = (element: TextElement) => element.lineHeight ?? Math.round(element.fontSize * 1.2);

const corners = (rect: Rect): Pt[] => [{ x: rect.x0, y: rect.y0 }, { x: rect.x1, y: rect.y0 }, { x: rect.x1, y: rect.y1 }, { x: rect.x0, y: rect.y1 }];
const boundsOf = (points: Pt[]): Rect => ({ x0: Math.min(...points.map(p => p.x)), y0: Math.min(...points.map(p => p.y)), x1: Math.max(...points.map(p => p.x)), y1: Math.max(...points.map(p => p.y)) });

/** The exact outline of a rect after the SVG `rotate(deg cx cy)` the renderer applies. */
function rotatedPoly(rect: Rect, rotate: { deg: number; cx: number; cy: number } | undefined): Pt[] {
  if (!rotate) return corners(rect);
  const rad = rotate.deg * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  return corners(rect).map(({ x, y }) => ({ x: rotate.cx + (x - rotate.cx) * cos - (y - rotate.cy) * sin, y: rotate.cy + (x - rotate.cx) * sin + (y - rotate.cy) * cos }));
}

const shapeOfRect = (rect: Rect, rotate?: { deg: number; cx: number; cy: number }): Shape => {
  if (!rotate) return { rect };
  const poly = rotatedPoly(rect, rotate);
  return { rect: boundsOf(poly), poly };
};

/** The wrapped lines of a text element and the box each one really occupies (glyph run, ascent to descent). */
export function textGeometry(element: TextElement, fonts?: FontResolver): { lines: string[]; rects: Rect[]; shapes: Shape[]; error?: 'word-too-wide' } {
  const measure = measureOf(element, fonts);
  let lines: string[];
  try { lines = element.wrapWidth ? wrapLines(element.text, element.fontSize, element.wrapWidth, measure) : (element.text.trim() ? [element.text] : []); }
  catch { return { lines: [], rects: [], shapes: [], error: 'word-too-wide' }; }
  const lh = lineHeightOf(element);
  const shapes = lines.map((line, index) => {
    const width = measure(line);
    const left = element.anchor === 'end' ? element.x - width : element.anchor === 'middle' ? element.x - width / 2 : element.x;
    const baseline = element.y + index * lh;
    return shapeOfRect({ x0: left, y0: baseline - element.fontSize * ASCENT, x1: left + width, y1: baseline + element.fontSize * DESCENT }, element.rotate);
  });
  return { lines, rects: shapes.map(shape => shape.rect), shapes };
}

const union = (rects: Rect[]): Rect | undefined => rects.length ? { x0: Math.min(...rects.map(r => r.x0)), y0: Math.min(...rects.map(r => r.y0)), x1: Math.max(...rects.map(r => r.x1)), y1: Math.max(...rects.map(r => r.y1)) } : undefined;

/** Convex hull (monotone chain): the separating-axis test needs convex outlines, and a hull never under-reports an overlap. */
function convexHull(points: Pt[]): Pt[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;
  const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const p of sorted) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  for (const p of [...sorted].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function shapesOf(element: LayoutElement, fonts?: FontResolver): Shape[] {
  switch (element.kind) {
    case 'path': {
      const polygons = placedPolygons(element);
      if (!polygons) return [shapeOfRect({ x0: element.x, y0: element.y, x1: element.x + element.width, y1: element.y + element.height }, element.rotate)];
      const hull = convexHull(polygons.flat());
      return hull.length >= 3 ? [{ rect: boundsOf(hull), poly: hull }] : [];
    }
    case 'text': return textGeometry(element, fonts).shapes;
    case 'circle': return [{ rect: { x0: element.cx - element.r, y0: element.cy - element.r, x1: element.cx + element.r, y1: element.cy + element.r }, circle: { cx: element.cx, cy: element.cy, r: element.r } }];
    case 'rect': return [shapeOfRect({ x0: element.x, y0: element.y, x1: element.x + element.width, y1: element.y + element.height }, element.rotate)];
    case 'shade': return [];
    default: return [{ rect: { x0: element.x, y0: element.y, x1: element.x + element.width, y1: element.y + element.height } }];
  }
}

const distToSegment = (p: Pt, a: Pt, b: Pt) => {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

/** Gap between two convex polygons (separating-axis test; negative depth when they overlap). */
function polygonGap(a: Pt[], b: Pt[]): number {
  let separation = -Infinity;
  for (const poly of [a, b]) for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const length = Math.hypot(q.x - p.x, q.y - p.y) || 1, nx = (q.y - p.y) / length, ny = -(q.x - p.x) / length;
    const project = (points: Pt[]) => points.map(point => point.x * nx + point.y * ny);
    const pa = project(a), pb = project(b);
    separation = Math.max(separation, Math.max(Math.min(...pa) - Math.max(...pb), Math.min(...pb) - Math.max(...pa)));
  }
  if (separation <= 0) return separation;
  let best = Infinity;
  for (const [from, to] of [[a, b], [b, a]] as const) for (const point of from) for (let i = 0; i < to.length; i++) best = Math.min(best, distToSegment(point, to[i], to[(i + 1) % to.length]));
  return best;
}

/** Signed clear space between a text line and a shape: negative when they overlap. */
export function clearance(line: Shape, shape: Shape): number {
  const a = line.poly ?? corners(line.rect);
  if (shape.circle) {
    const { cx, cy, r } = shape.circle, centre = { x: cx, y: cy };
    const inside = polygonGap(a, [{ x: cx - 0.01, y: cy - 0.01 }, { x: cx + 0.01, y: cy - 0.01 }, { x: cx + 0.01, y: cy + 0.01 }, { x: cx - 0.01, y: cy + 0.01 }]) <= 0;
    const distance = inside ? 0 : Math.min(...a.map((point, i) => distToSegment(centre, point, a[(i + 1) % a.length])));
    return distance - r;
  }
  return polygonGap(a, shape.poly ?? corners(shape.rect));
}

/** The ids that belong to one obstacle (an arrow is a circle plus three bars): copy is judged against it as a whole. */
export function groupOf(id: string) {
  if (id.startsWith('deco-next')) return 'deco-next';
  const optional = /^deco-opt-[a-z0-9]+/u.exec(id);
  if (optional) return optional[0];
  if (id.startsWith('cta-')) return 'cta';
  if (id.startsWith('price-tag')) return 'price-tag';
  if (id.startsWith('product-')) return 'product';
  return id;
}

/** Only purely decorative obstacles may be removed as a last resort. */
const DROPPABLE = /^(deco-next|deco-number|deco-issue|deco-site|deco-sticker|deco-opt|deco-art-(numeral|initial))/u;
const STICKER_GROUP = ['deco-sticker', 'brand-name'];

const f1 = (value: number) => Math.round(value);

const sizeOf = (layout: SlideLayout, options: QaOptions) => ({ size: canvasOf(layout), safe: options.safe ?? defaultSafeArea(canvasOf(layout)) });

/** All problems of a layout, without changing it. Errors block delivery; warnings are only recorded. */
export function checkLayout(layout: SlideLayout, options: QaOptions = {}): QaIssue[] {
  const { fonts } = options;
  const minGap = options.minGap ?? QA_MIN_GAP, textGap = options.textGap ?? QA_TEXT_GAP, pad = options.containerPad ?? 24;
  const { size, safe } = sizeOf(layout, options);
  const issues: QaIssue[] = [];
  const visible = layout.elements.filter(element => !element.hidden);
  const containers = visible.flatMap(element => element.kind === 'rect' && !element.rotate && roleOf(element) === 'container' ? [element] : []);
  const texts = visible.flatMap(element => element.kind === 'text' ? [{ element, role: roleOf(element), geometry: textGeometry(element, fonts) }] : []);

  for (const { element, role, geometry } of texts) {
    if (role === 'decor') continue;
    if (geometry.error) { issues.push({ code: 'word-too-wide', severity: 'error', id: element.id, detail: `a word is wider than the ${element.wrapWidth}px box at ${element.fontSize}px` }); continue; }
    if (element.maxLines && geometry.lines.length > element.maxLines) issues.push({ code: 'overflow-lines', severity: 'error', id: element.id, detail: `${geometry.lines.length} lines, at most ${element.maxLines}` });
    const box = union(geometry.rects);
    if (!box) continue;
    if (box.x0 < -0.5 || box.y0 < -0.5 || box.x1 > size.width + 0.5 || box.y1 > size.height + 0.5) issues.push({ code: 'outside-canvas', severity: 'error', id: element.id, detail: `text box ${f1(box.x0)},${f1(box.y0)}–${f1(box.x1)},${f1(box.y1)} leaves the ${size.width}×${size.height} canvas` });
    if (!isCopy(role)) continue;
    if (box.x0 < safe.left - 0.5 || box.x1 > size.width - safe.right + 0.5 || box.y0 < safe.top - 0.5 || box.y1 > size.height - safe.bottom + 0.5) issues.push({ code: 'outside-safe', severity: 'error', id: element.id, detail: `text box ${f1(box.x0)},${f1(box.y0)}–${f1(box.x1)},${f1(box.y1)} is outside the safe area` });
    const first = geometry.rects[0];
    const anchorX = (first.x0 + first.x1) / 2, anchorY = element.y - element.fontSize * 0.3;
    const container = containers.filter(c => anchorX >= c.x && anchorX <= c.x + c.width && anchorY >= c.y && anchorY <= c.y + c.height).sort((a, b) => a.width * a.height - b.width * b.height)[0];
    if (container && !element.rotate && (box.x0 < container.x + pad - 0.5 || box.x1 > container.x + container.width - pad + 0.5 || box.y1 > container.y + container.height - 8 + 0.5)) {
      issues.push({ code: 'outside-container', severity: 'error', id: element.id, other: container.id, detail: `text box ${f1(box.x0)},${f1(box.y0)}–${f1(box.x1)},${f1(box.y1)} is not inside ${container.id}` });
    }
  }

  const copies = texts.filter(item => isCopy(item.role) && !item.geometry.error && item.geometry.rects.length);
  for (const copy of copies) {
    const seen = new Set<string>();
    for (const other of visible) {
      if (other.id === copy.element.id) continue;
      const role = roleOf(other);
      const asText = other.kind === 'text';
      if (!(role === 'obstacle' || role === 'text-label' || role === 'text-meta' || (isCopy(role) && asText))) continue;
      if (isCopy(role) && copies.indexOf(copy) > copies.findIndex(item => item.element.id === other.id)) continue;
      const gap = asText ? textGap : minGap;
      let worst = Infinity;
      for (const shape of shapesOf(other, fonts)) for (const line of copy.geometry.shapes) worst = Math.min(worst, clearance(line, shape));
      const group = groupOf(other.id);
      if (worst < gap && !seen.has(group)) {
        seen.add(group);
        issues.push({ code: isCopy(role) ? 'text-text' : 'text-obstacle', severity: 'error', id: copy.element.id, other: other.id, detail: worst < 0 ? `overlaps ${other.id} by ${f1(-worst)}px` : `only ${f1(worst)}px from ${other.id} (needs ${gap})` });
      }
    }
  }

  // Big decorative type is an obstacle for all other visible text (kicker, counter, headline, body), not only for the main copy.
  const bold = visible.flatMap(element => element.kind === 'text' && isBoldDecor(element) ? [element] : []);
  if (bold.length) {
    for (const subject of texts) {
      if (subject.role === 'decor' || subject.geometry.error || !subject.geometry.shapes.length) continue;
      for (const decor of bold) {
        if (decor.id === subject.element.id) continue;
        let worst = Infinity;
        for (const shape of decorShapes(decor, fonts)) for (const line of subject.geometry.shapes) worst = Math.min(worst, clearance(line, shape));
        if (worst < textGap) issues.push({ code: 'text-obstacle', severity: 'error', id: subject.element.id, other: decor.id, detail: worst < 0 ? `overlaps the decorative ${decor.id} by ${f1(-worst)}px` : `only ${f1(worst)}px from the decorative ${decor.id}` });
      }
    }
  }

  // The footer row (counter, contact line, brand name) keeps clear of the logo and of itself.
  for (const meta of texts.filter(item => item.role === 'text-meta' && item.geometry.shapes.length)) {
    for (const other of visible) {
      if (other.id === meta.element.id || !(other.kind === 'logo' || (other.kind === 'text' && roleOf(other) === 'text-meta'))) continue;
      let worst = Infinity;
      for (const shape of shapesOf(other, fonts)) for (const line of meta.geometry.shapes) worst = Math.min(worst, clearance(line, shape));
      if (worst < 8 && !(other.kind === 'text' && other.id < meta.element.id)) issues.push({ code: 'text-obstacle', severity: 'error', id: meta.element.id, other: other.id, detail: worst < 0 ? `overlaps ${other.id} by ${f1(-worst)}px` : `only ${f1(worst)}px from ${other.id}` });
    }
  }

  if (options.contrast !== false) {
    const seen = new Set<string>();
    try {
      for (const issue of contrastIssues(layout, fonts)) if (!seen.has(issue.id)) { seen.add(issue.id); issues.push({ code: 'contrast', severity: 'warn', id: issue.id, detail: `contrast ${issue.ratio}:1 needs ${issue.required}:1 over ${issue.photo}` }); }
    } catch { /* an unmeasurable text is already reported above */ }
  }
  return issues;
}

type Mutable = LayoutElement[];
const at = (elements: Mutable, id: string) => elements.findIndex(element => element.id === id);

function moveBy(element: LayoutElement, dy: number): LayoutElement {
  if (element.kind === 'circle') return { ...element, cy: element.cy + dy };
  if (element.kind === 'shade') return element;
  const rotate = (element.kind === 'rect' || element.kind === 'text' || element.kind === 'path') && element.rotate ? { rotate: { ...element.rotate, cy: element.rotate.cy + dy } } : {};
  return { ...element, y: element.y + dy, ...rotate } as LayoutElement;
}

const lastBottom = (element: TextElement, fonts?: FontResolver) => {
  const geometry = textGeometry(element, fonts);
  return geometry.rects.length ? geometry.rects[geometry.rects.length - 1].y1 : element.y;
};

/** After a text grew or shrank, the elements stacked under it follow (body under headline, button under copy). */
function reflow(elements: Mutable, changedId: string, before: number, after: number) {
  const delta = Math.round(after - before);
  if (!delta) return;
  const changed = elements.find(element => element.id === changedId);
  if (!changed || changed.kind !== 'text') return;
  const limit = changed.y;
  const cta = elements.find(element => element.id === 'cta-button');
  const shiftIds = new Set<string>();
  const roleOfChanged = roleOf(changed);
  for (const element of elements) {
    if (element.hidden || element.id === changedId) continue;
    const below = element.kind === 'text' ? element.y > limit : element.kind === 'rect' || element.kind === 'path' ? element.y > limit : false;
    if (!below) continue;
    const role = roleOf(element);
    if (element.kind === 'text' && role === 'text-body' && roleOfChanged === 'text-headline') shiftIds.add(element.id);
    // The button's offset shadow travels with it (it stayed behind when the button moved up).
    if (element.id === 'cta-button' || element.id === 'cta-label' || element.id === 'deco-cta-shadow') shiftIds.add(element.id);
    if (element.id === 'deco-shadow' && cta && cta.kind === 'rect' && element.kind === 'rect' && element.y - cta.y === 12 && element.x - cta.x === 12) shiftIds.add(element.id);
  }
  for (const id of shiftIds) { const index = at(elements, id); elements[index] = moveBy(elements[index], delta); }
}

function withText(element: TextElement, patch: Partial<TextElement>): TextElement { return { ...element, ...patch }; }

const fitsAs = (element: TextElement, fonts?: FontResolver) => {
  const geometry = textGeometry(element, fonts);
  return !geometry.error && (!element.maxLines || geometry.lines.length <= element.maxLines);
};

const evenDown = (value: number) => Math.floor(value / 2) * 2;

/** Font size for the next shrink step: about 8 % smaller, never below the role's minimum. */
function shrunk(element: TextElement, role: QaRole, toMin: boolean) {
  const min = role === 'text-headline' ? QA_MIN_FONT['text-headline'] : QA_MIN_FONT['text-body'];
  if (element.fontSize <= min) return undefined;
  const next = toMin ? min : Math.max(min, Math.min(element.fontSize - 2, evenDown(element.fontSize * 0.92)));
  const ratio = (element.lineHeight ?? element.fontSize * 1.2) / element.fontSize;
  return withText(element, { fontSize: next, lineHeight: Math.round(next * ratio) });
}

type Hits = { codes: Set<QaCode>; obstacles: string[] };

/**
 * Repairs a layout. At most `maxSteps` rounds; each round gives every offending copy element the next rung of its ladder:
 * 1 narrow (reserve the obstacle's column / stay inside the card), 2 shrink a step, 3 shrink to the role minimum,
 * 4 move clear of the obstacle, 5 hide a purely decorative obstacle. Deterministic, never adds elements.
 */
export function fixLayout(input: SlideLayout, options: QaOptions = {}, maxSteps = QA_MAX_STEPS): { layout: SlideLayout; report: LayoutQaReport } {
  const { fonts } = options;
  const minGap = options.minGap ?? QA_MIN_GAP, pad = options.containerPad ?? 24;
  const { size, safe } = sizeOf(input, options);
  let layout = slideLayout.parse(input);
  const first = checkLayout(layout, options);
  const fixes: QaFix[] = [];
  const rung = new Map<string, number>();
  let issues = first;
  let steps = 0;
  const LADDER = ['narrow', 'shrink', 'shrink-min', 'relocate', 'drop'] as const;

  for (let step = 1; step <= maxSteps; step++) {
    const errors = issues.filter(issue => issue.severity === 'error');
    if (!errors.length) break;
    const targets = new Map<string, Hits>();
    for (const issue of errors) {
      // Two overlapping texts: the lower one gives way.
      let target = issue.id;
      if (issue.code === 'text-text' && issue.other) {
        const a = layout.elements.find(element => element.id === issue.id), b = layout.elements.find(element => element.id === issue.other);
        if (a?.kind === 'text' && b?.kind === 'text' && b.y > a.y) target = b.id;
      }
      const hits = targets.get(target) ?? { codes: new Set<QaCode>(), obstacles: [] };
      hits.codes.add(issue.code);
      const obstacle = target === issue.id ? issue.other : issue.id;
      if ((issue.code === 'text-obstacle' || issue.code === 'text-text') && obstacle) hits.obstacles.push(obstacle);
      targets.set(target, hits);
    }
    let changed = false;
    for (const [id, hits] of targets) {
      let index = at(layout.elements, id);
      let element = layout.elements[index];
      if (!element || element.kind !== 'text') {
        // An obstacle that itself is the problem (off canvas): nothing to move automatically.
        continue;
      }
      const role = roleOf(element);
      if (!isCopy(role) && !hits.codes.has('outside-canvas')) {
        // A label or counter that runs over a big decorative numeral cannot be moved: the numeral gives way.
        const bolds = [...new Set(hits.obstacles)].filter(other => { const candidate = layout.elements.find(item => item.id === other); return candidate && isBoldDecor(candidate); });
        if (bolds.length) {
          layout = slideLayout.parse({ ...layout, elements: layout.elements.map(candidate => bolds.includes(candidate.id) ? { ...candidate, hidden: true } as LayoutElement : candidate) });
          fixes.push({ step, action: 'drop-obstacle', id: bolds.join(','), detail: `hid ${bolds.join(', ')}` });
          changed = true;
        }
        continue;
      }
      // An optional signature piece (`deco-opt-*`) yields before the copy is shrunk or moved.
      const optional = [...new Set(hits.obstacles)].filter(other => other.startsWith('deco-opt'));
      if (optional.length) {
        const ids = new Set(optional.flatMap(other => layout.elements.filter(candidate => candidate.id.startsWith(groupOf(other))).map(candidate => candidate.id)));
        layout = slideLayout.parse({ ...layout, elements: layout.elements.map(candidate => ids.has(candidate.id) ? { ...candidate, hidden: true } as LayoutElement : candidate) });
        fixes.push({ step, action: 'drop-obstacle', id: optional.join(','), detail: `hid ${[...ids].join(', ')}` });
        changed = true;
        continue;
      }
      let current: TextElement = element;
      const elements: Mutable = [...layout.elements];
      let r = rung.get(id) ?? 0;
      let done = false;
      while (r < LADDER.length && !done) {
        const action = LADDER[r++];
        element = current;
        const text = current;
        const before = lastBottom(text, fonts);
        const geometry = textGeometry(text, fonts);
        const box = union(geometry.rects);
        const obstacleShapes = hits.obstacles.flatMap(other => layout.elements.filter(candidate => !candidate.hidden && groupOf(candidate.id) === groupOf(other)).flatMap(candidate => shapesOf(candidate, fonts)));
        if (action === 'narrow') {
          if (text.anchor === 'middle' || text.anchor === 'end' || text.rotate || !text.wrapWidth) continue;
          const wrapWidth = text.wrapWidth;
          let right = size.width - safe.right;
          const container = layout.elements.find(candidate => candidate.kind === 'rect' && !candidate.hidden && !candidate.rotate && roleOf(candidate) === 'container' && text.x >= candidate.x && text.x <= candidate.x + candidate.width && text.y >= candidate.y && text.y <= candidate.y + candidate.height);
          if (container?.kind === 'rect') right = Math.min(right, container.x + container.width - pad);
          const blockers = obstacleShapes.filter(shape => shape.rect.x0 > text.x + 40 && shape.rect.x0 < text.x + wrapWidth);
          for (const shape of blockers) right = Math.min(right, shape.rect.x0 - minGap - (shape.circle ? 0 : 0));
          const width = Math.floor(right - text.x);
          if (width >= wrapWidth || width < Math.max(240, text.fontSize * 6)) continue;
          let next = withText(text, { wrapWidth: width });
          // The narrower column may need one more line than the template allows: shrink until it fits again.
          for (let guard = 0; guard < 12 && !fitsAs(next, fonts); guard++) { const smaller = shrunk(next, role, false); if (!smaller) break; next = smaller; }
          if (!fitsAs(next, fonts)) continue;
          elements[index] = next;
          reflow(elements, id, before, lastBottom(next, fonts));
          fixes.push({ step, action: 'narrow', id, detail: `wrap ${wrapWidth}→${width}px${next.fontSize !== text.fontSize ? `, size ${text.fontSize}→${next.fontSize}` : ''}` });
          done = true;
        } else if (action === 'shrink' || action === 'shrink-min') {
          let next = shrunk(text, role, action === 'shrink-min');
          if (!next) continue;
          // Copy that cannot wrap at all (a very long word) keeps shrinking until it can.
          if (hits.codes.has('word-too-wide') || hits.codes.has('overflow-lines')) for (let guard = 0; guard < 24 && !fitsAs(next!, fonts); guard++) { const smaller = shrunk(next!, role, false); if (!smaller) break; next = smaller; }
          elements[index] = next;
          reflow(elements, id, before, lastBottom(next, fonts));
          fixes.push({ step, action: 'shrink', id, detail: `size ${text.fontSize}→${next.fontSize}` });
          done = true;
        } else if (action === 'relocate') {
          if (!box || text.rotate || !obstacleShapes.length) continue;
          const container = layout.elements.find(candidate => candidate.kind === 'rect' && !candidate.hidden && !candidate.rotate && roleOf(candidate) === 'container' && text.x >= candidate.x && text.x <= candidate.x + candidate.width && text.y >= candidate.y && text.y <= candidate.y + candidate.height);
          const top = Math.max(safe.top, container?.kind === 'rect' ? container.y + pad : 0), bottom = Math.min(size.height - safe.bottom, container?.kind === 'rect' ? container.y + container.height - pad : size.height);
          const below = Math.max(...obstacleShapes.map(shape => shape.rect.y1)) + minGap - box.y0;
          const above = Math.min(...obstacleShapes.map(shape => shape.rect.y0)) - minGap - box.y1;
          const fits = (dy: number) => box.y0 + dy >= top && box.y1 + dy <= bottom;
          const moves = [below, above].filter(dy => fits(dy)).sort((a, b) => Math.abs(a) - Math.abs(b));
          if (!moves.length) continue;
          const dy = moves[0] > 0 ? Math.ceil(moves[0]) + 1 : Math.floor(moves[0]) - 1;
          elements[index] = moveBy(text, dy);
          if (dy > 0) reflow(elements, id, before, before + dy);
          fixes.push({ step, action: 'relocate', id, detail: `moved ${dy > 0 ? 'down' : 'up'} ${Math.abs(dy)}px` });
          done = true;
        } else {
          const victims = [...new Set(hits.obstacles)].filter(other => DROPPABLE.test(other));
          if (!victims.length) continue;
          const ids = new Set(victims.flatMap(other => groupOf(other) === 'deco-next' ? layout.elements.filter(candidate => candidate.id.startsWith('deco-next')).map(candidate => candidate.id) : groupOf(other).startsWith('deco-opt-') ? layout.elements.filter(candidate => candidate.id.startsWith(groupOf(other))).map(candidate => candidate.id) : other === 'deco-sticker' ? STICKER_GROUP : [other]));
          for (let k = 0; k < elements.length; k++) if (ids.has(elements[k].id)) elements[k] = { ...elements[k], hidden: true } as LayoutElement;
          fixes.push({ step, action: 'drop-obstacle', id: victims.join(','), detail: `hid ${[...ids].join(', ')}` });
          done = true;
        }
        if (done) { layout = slideLayout.parse({ ...layout, elements }); index = at(layout.elements, id); const updated = layout.elements[index]; if (updated?.kind !== 'text') break; current = updated; }
      }
      rung.set(id, r);
      changed = changed || done;
    }
    steps = step;
    if (!changed) break;
    issues = checkLayout(layout, options);
  }
  issues = checkLayout(layout, options);
  const ok = !issues.some(issue => issue.severity === 'error');
  return { layout, report: { ok, issues, fixes, initialIssues: first.length, steps } };
}

/** Words that cannot fit a line even at the smallest size are cut with an ellipsis, so one odd word never fails a whole carousel. */
export function truncateWideWords(text: string, maxWidth: number, measure: (value: string) => number) {
  return text.split(/(\s+)/u).map(part => {
    if (!part.trim() || measure(part) <= maxWidth) return part;
    let cut = Array.from(part);
    while (cut.length > 1 && measure(`${cut.join('')}…`) > maxWidth) cut = cut.slice(0, -1);
    return `${cut.join('')}…`;
  }).join('');
}

/** What is stored with a generated item: small, bounded, free of copy. */
export const layoutQaEntry = z.object({
  slide: z.number().int().min(1).max(20),
  ok: z.boolean(),
  fallback: z.enum(['classic', 'template']).optional(),
  reason: z.string().max(80).optional(),
  issues: z.array(z.object({ code: z.string().max(40), severity: z.enum(['error', 'warn']), id: z.string().max(60), other: z.string().max(60).optional() }).strict()).max(12),
  fixes: z.array(z.object({ action: z.string().max(40), id: z.string().max(120) }).strict()).max(12),
}).strict();
export type LayoutQaEntry = z.infer<typeof layoutQaEntry>;

export function qaEntry(slide: number, report: LayoutQaReport, extra: { fallback?: 'classic' | 'template'; reason?: string } = {}): LayoutQaEntry {
  return {
    slide, ok: report.ok, ...(extra.fallback ? { fallback: extra.fallback } : {}), ...(extra.reason ? { reason: extra.reason.slice(0, 80) } : {}),
    issues: report.issues.slice(0, 12).map(issue => ({ code: issue.code, severity: issue.severity, id: issue.id.slice(0, 60), ...(issue.other ? { other: issue.other.slice(0, 60) } : {}) })),
    fixes: report.fixes.slice(0, 12).map(fix => ({ action: fix.action, id: fix.id.slice(0, 120) })),
  };
}
