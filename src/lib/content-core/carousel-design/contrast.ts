import { approximateTextWidth, canvasOf, wrapLines, type FontResolver, type LayoutElement, type SlideLayout } from '../carousel-layout';
import { contrastRatio } from '../carousel-theme';
import { flattenPath, pointInPolygons, type Pt } from '../carousel-path';
import { mix } from './theme';

/** Stand-ins for a photo behind a layout: bright, mid and black. A layout is readable only if it passes on all of them. */
export const PHOTO_STAND_INS = ['#FFFFFF', '#808080', '#000000'] as const;

export type ContrastIssue = { id: string; ratio: number; required: number; backdrop: string; photo: string; point: { x: number; y: number } };

type Point = { x: number; y: number };

/** Flattened outlines of path elements, computed once per element object. */
const outlines = new WeakMap<object, Pt[][] | null>();
function outlineOf(element: Extract<LayoutElement, { kind: 'path' }>) {
  let found = outlines.get(element);
  if (found === undefined) { found = flattenPath(element.d) ?? null; outlines.set(element, found); }
  return found;
}

/** 0 at the centre, 1 at the edge of the inscribed ellipse, shaped like the eased stops of the SVG radial gradient. */
function radialFall(element: { x: number; y: number; width: number; height: number }, point: Point) {
  const d = Math.min(1, Math.hypot((point.x - element.x - element.width / 2) / (element.width / 2), (point.y - element.y - element.height / 2) / (element.height / 2)));
  const stops: Array<[number, number]> = [[0, 1], [0.3, 0.72], [0.55, 0.38], [0.8, 0.12], [1, 0]];
  const i = Math.max(1, stops.findIndex(([at]) => at >= d));
  const [d0, k0] = stops[i - 1], [d1, k1] = stops[i];
  const k = k0 + (k1 - k0) * (d - d0) / (d1 - d0);
  return 1 - k;
}

function insideRect(element: Extract<LayoutElement, { kind: 'rect' | 'gradient' | 'product' }>, point: Point) {
  let { x, y } = point;
  if (element.kind === 'rect' && element.rotate) {
    const rad = -element.rotate.deg * Math.PI / 180, dx = x - element.rotate.cx, dy = y - element.rotate.cy;
    x = element.rotate.cx + dx * Math.cos(rad) - dy * Math.sin(rad);
    y = element.rotate.cy + dx * Math.sin(rad) + dy * Math.cos(rad);
  }
  return x >= element.x && x <= element.x + element.width && y >= element.y && y <= element.y + element.height;
}

/** Colour of the layout at a point just before element `upTo` is drawn, over a photo stand-in. */
export function backdropAt(layout: SlideLayout, upTo: number, point: Point, photo: string): string {
  const size = canvasOf(layout);
  let color = photo;
  for (let i = 0; i < upTo; i++) {
    const element = layout.elements[i];
    if (element.hidden) continue;
    let fill: string | undefined, alpha = 0;
    // A blended layer (photo grade, grain) tints what is under it but is no surface of its own.
    if ('blend' in element && element.blend) continue;
    switch (element.kind) {
      case 'path': {
        const outline = element.fill ? outlineOf(element) : null;
        if (!outline || !element.fill) break;
        let local = point;
        if (element.rotate) {
          const rad = -element.rotate.deg * Math.PI / 180, dx = point.x - element.rotate.cx, dy = point.y - element.rotate.cy;
          local = { x: element.rotate.cx + dx * Math.cos(rad) - dy * Math.sin(rad), y: element.rotate.cy + dx * Math.sin(rad) + dy * Math.cos(rad) };
        }
        if (pointInPolygons(outline, { x: local.x - element.x, y: local.y - element.y }, Boolean(element.evenodd))) { fill = element.fill2 ? mix(element.fill, element.fill2, 0.5) : element.fill; alpha = element.opacity ?? 1; }
        break;
      }
      case 'rect': case 'product': if (insideRect(element, point)) { fill = element.fill; alpha = element.opacity ?? 1; } break;
      case 'circle': if ((point.x - element.cx) ** 2 + (point.y - element.cy) ** 2 <= element.r ** 2) { fill = element.fill; alpha = element.opacity ?? 1; } break;
      case 'gradient': if (insideRect(element, point)) {
        const along = element.direction === 'radial' ? radialFall(element, point) : element.direction === 'down' ? (point.y - element.y) / element.height : element.direction === 'up' ? 1 - (point.y - element.y) / element.height : element.direction === 'right' ? (point.x - element.x) / element.width : 1 - (point.x - element.x) / element.width;
        fill = element.fill; alpha = (element.from + (element.to - element.from) * Math.max(0, Math.min(1, along))) * (element.opacity ?? 1);
      } break;
      case 'shade': {
        const t = point.y / size.height;
        const stops: Array<[number, number]> = [[0, 0.12], [0.34, 0.1], [0.62, 0.78], [1, 0.98]];
        const upper = stops.findIndex(([at]) => at >= t);
        const [t0, a0] = stops[Math.max(0, upper - 1)], [t1, a1] = stops[Math.max(0, upper)];
        fill = '#071018'; alpha = t1 === t0 ? a1 : a0 + (a1 - a0) * (t - t0) / (t1 - t0);
      } break;
      default: break;
    }
    if (fill && alpha > 0) color = mix(color, fill, Math.min(1, alpha));
  }
  return color;
}

function textLines(element: Extract<LayoutElement, { kind: 'text' }>, fonts?: FontResolver) {
  const font = fonts?.(element.fontFamily, element.weight);
  const spacing = element.letterSpacing ?? 0;
  const measure = font ? (value: string) => font.measure(value, element.fontSize, spacing) : (value: string) => approximateTextWidth(value, element.fontSize);
  const lines = element.wrapWidth ? wrapLines(element.text, element.fontSize, element.wrapWidth, measure) : [element.text];
  return { lines, measure };
}

/**
 * The contrast gate: every text element (decorative `deco-*` ones excepted) is composited over the layers drawn
 * before it, for each photo stand-in, and sampled at the left, middle and right of its first, middle and last line.
 * Required ratio is 4.5, or 3 for bold text of 24px and more (the WCAG large-text rule).
 */
export function contrastIssues(layout: SlideLayout, fonts?: FontResolver, photos: readonly string[] = PHOTO_STAND_INS): ContrastIssue[] {
  const issues: ContrastIssue[] = [];
  layout.elements.forEach((element, index) => {
    if (element.kind !== 'text' || element.hidden || element.id.startsWith('deco-')) return;
    const { lines, measure } = textLines(element, fonts);
    const lineHeight = element.lineHeight ?? Math.round(element.fontSize * 1.2);
    const required = element.weight >= 600 && element.fontSize >= 24 ? 3 : 4.5;
    // A marker, underline or squiggle is drawn in the accent colour behind or under the words: the words themselves keep reading as `accentInk` (marker) or the plain fill.
    const markerStyle = element.accentStyle && element.accentStyle !== 'color';
    const fills = [element.fill, ...(element.accentWords?.length && element.accentFill && !markerStyle ? [element.accentFill] : [])];
    if (element.accentStyle === 'highlight' && element.accentFill && contrastRatio(element.accentInk ?? element.fill, element.accentFill) < required) issues.push({ id: element.id, ratio: Math.round(contrastRatio(element.accentInk ?? element.fill, element.accentFill) * 100) / 100, required, backdrop: element.accentFill, photo: 'marker', point: { x: Math.round(element.x), y: Math.round(element.y) } });
    const rows = new Set([0, Math.floor((lines.length - 1) / 2), lines.length - 1]);
    for (const photo of photos) for (const row of rows) {
      const width = measure(lines[row] ?? '');
      const left = element.anchor === 'end' ? element.x - width : element.anchor === 'middle' ? element.x - width / 2 : element.x;
      const y = element.y + row * lineHeight - element.fontSize * 0.3;
      for (const x of [left + 2, left + width / 2, left + width - 2]) {
        const backdrop = backdropAt(layout, index, { x, y }, photo);
        for (const fill of fills) {
          const shown = element.opacity !== undefined ? mix(backdrop, fill, element.opacity) : fill;
          const ratio = contrastRatio(shown, backdrop);
          if (ratio < required) issues.push({ id: element.id, ratio: Math.round(ratio * 100) / 100, required, backdrop, photo, point: { x: Math.round(x), y: Math.round(y) } });
        }
      }
    }
  });
  return issues;
}
