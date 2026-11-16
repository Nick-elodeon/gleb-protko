/**
 * Pure operations of the layer editor (package C, rows 23–28). No I/O, safe to import in the browser: add / remove / reorder
 * layers, align, snap, and the undo/redo history. Every function returns a NEW validated `SlideLayout`.
 * Element order in `layout.elements` is the stacking order: the first is at the back, the last is in front.
 */
import {
  slideLayout, canvasOf, elementBox, updateLayoutElement, applyStyleToAllSlides, SLIDE_WIDTH,
  type SlideLayout, type LayoutElement, type ElementBox, type CanvasSize,
} from "@/lib/content-core/carousel-layout";

export { applyStyleToAllSlides, canvasOf, elementBox };
export type { SlideLayout, LayoutElement };

export const SAFE_MARGIN = 48;
/** Instagram profile grid shows the middle 3:4 of a 4:5 post: that is 1012 px of the 1080 px width … vertically 1350 → 1080·4/3. */
export const GRID_CROP = { ratio: 3 / 4 } as const;
export const MAX_ELEMENTS = 60;
export const MAX_HISTORY = 100;

export const dashless = (id: string) => id.replace(/-/gu, "");
export const redash = (id: string) => {
  const m = id.match(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/u);
  return m ? m.slice(1).join("-") : id;
};

const clone = (l: SlideLayout): SlideLayout => structuredClone(l);
const parse = (l: unknown) => slideLayout.parse(l);

export function newId(layout: SlideLayout, prefix: string): string {
  const used = new Set(layout.elements.map((e) => e.id));
  for (let n = 1; n < 1000; n++) { const id = `${prefix}-${n}`; if (!used.has(id)) return id; }
  throw new Error("LAYOUT_ID_EXHAUSTED");
}
function push(layout: SlideLayout, el: LayoutElement): SlideLayout {
  if (layout.elements.length >= MAX_ELEMENTS) throw new Error("Слишком много слоёв на слайде (не больше 60).");
  return parse({ ...clone(layout), elements: [...layout.elements, el] });
}

export function addText(layout: SlideLayout, o: { text?: string; x?: number; y?: number; fill?: string; fontSize?: number } = {}): { layout: SlideLayout; id: string } {
  const id = newId(layout, "text");
  const size = canvasOf(layout);
  const el: LayoutElement = { id, kind: "text", text: o.text ?? "Новый текст", x: o.x ?? SAFE_MARGIN + 36, y: o.y ?? Math.round(size.height / 2), fontSize: o.fontSize ?? 56, weight: 700, fill: o.fill ?? "#FFFFFF", wrapWidth: 760, maxLines: 6, lineHeight: Math.round((o.fontSize ?? 56) * 1.15) };
  return { layout: push(layout, el), id };
}
export function addRect(layout: SlideLayout, o: { fill?: string; x?: number; y?: number; width?: number; height?: number } = {}): { layout: SlideLayout; id: string } {
  const id = newId(layout, "shape");
  const size = canvasOf(layout);
  const width = o.width ?? 420, height = o.height ?? 120;
  return { layout: push(layout, { id, kind: "rect", x: o.x ?? Math.round((size.width - width) / 2), y: o.y ?? Math.round((size.height - height) / 2), width, height, rx: 24, fill: o.fill ?? "#FFFFFF", opacity: 1 }), id };
}
export function addCircle(layout: SlideLayout, o: { fill?: string } = {}): { layout: SlideLayout; id: string } {
  const id = newId(layout, "circle");
  const size = canvasOf(layout);
  return { layout: push(layout, { id, kind: "circle", cx: Math.round(size.width / 2), cy: Math.round(size.height / 2), r: 120, fill: o.fill ?? "#FFFFFF", opacity: 1 }), id };
}
/** A photo on the slide; `assetId` may be dashed or not. The box keeps the photo's proportions and fits the slide width. */
export function addImage(layout: SlideLayout, o: { assetId: string; naturalWidth: number; naturalHeight: number }): { layout: SlideLayout; id: string } {
  const id = newId(layout, "photo");
  const size = canvasOf(layout);
  const width = Math.min(720, size.width - 2 * SAFE_MARGIN);
  const height = Math.max(80, Math.min(size.height - 2 * SAFE_MARGIN, Math.round(width * o.naturalHeight / o.naturalWidth)));
  return { layout: push(layout, { id, kind: "image", assetId: dashless(o.assetId), x: Math.round((size.width - width) / 2), y: Math.round((size.height - height) / 2), width, height, naturalWidth: o.naturalWidth, naturalHeight: o.naturalHeight, fit: "cover", zoom: 1, focusX: 0.5, focusY: 0.5, rx: 24, opacity: 1, origin: "user" }), id };
}

export function removeElement(layout: SlideLayout, id: string): SlideLayout {
  if (!layout.elements.some((e) => e.id === id)) throw new Error("CAROUSEL_LAYOUT_ELEMENT_NOT_FOUND");
  return parse({ ...clone(layout), elements: layout.elements.filter((e) => e.id !== id) });
}
export function duplicateElement(layout: SlideLayout, id: string): { layout: SlideLayout; id: string } {
  const src = layout.elements.find((e) => e.id === id);
  if (!src || src.kind === "shade") throw new Error("CAROUSEL_LAYOUT_ELEMENT_NOT_FOUND");
  const nid = newId(layout, src.kind === "text" ? "text" : src.kind === "image" ? "photo" : "shape");
  const copy = structuredClone(src) as LayoutElement;
  (copy as { id: string }).id = nid;
  if ("x" in copy) { copy.x += 24; copy.y += 24; } else if (copy.kind === "circle") { copy.cx += 24; copy.cy += 24; }
  const idx = layout.elements.findIndex((e) => e.id === id);
  const elements = [...layout.elements]; elements.splice(idx + 1, 0, copy);
  if (elements.length > MAX_ELEMENTS) throw new Error("Слишком много слоёв на слайде (не больше 60).");
  return { layout: parse({ ...clone(layout), elements }), id: nid };
}

export type Stack = "front" | "back" | "forward" | "backward";
export function reorder(layout: SlideLayout, id: string, to: Stack): SlideLayout {
  const i = layout.elements.findIndex((e) => e.id === id);
  if (i < 0) throw new Error("CAROUSEL_LAYOUT_ELEMENT_NOT_FOUND");
  const elements = [...layout.elements];
  const [el] = elements.splice(i, 1);
  const j = to === "front" ? elements.length : to === "back" ? 0 : to === "forward" ? Math.min(elements.length, i + 1) : Math.max(0, i - 1);
  elements.splice(j, 0, el!);
  return parse({ ...clone(layout), elements });
}
/** Move a layer to an explicit place of the list (drag in the layer list). */
export function moveToIndex(layout: SlideLayout, id: string, index: number): SlideLayout {
  const i = layout.elements.findIndex((e) => e.id === id);
  if (i < 0) throw new Error("CAROUSEL_LAYOUT_ELEMENT_NOT_FOUND");
  const elements = [...layout.elements];
  const [el] = elements.splice(i, 1);
  elements.splice(Math.max(0, Math.min(elements.length, index)), 0, el!);
  return parse({ ...clone(layout), elements });
}

export function setElement(layout: SlideLayout, id: string, patch: Record<string, unknown>): SlideLayout { return updateLayoutElement(layout, id, patch); }
export function setBackground(layout: SlideLayout, b: { zoom?: number; focusX?: number; focusY?: number }): SlideLayout {
  return parse({ ...clone(layout), background: { ...layout.background, ...b } });
}

export type Align = "left" | "center" | "right" | "top" | "middle" | "bottom";
/** Align a layer to the safe frame of the slide. */
export function alignElement(layout: SlideLayout, id: string, how: Align): SlideLayout {
  const el = layout.elements.find((e) => e.id === id);
  if (!el || el.kind === "shade") return layout;
  const size = canvasOf(layout);
  const box = elementBox(el, size);
  let dx = 0, dy = 0;
  if (how === "left") dx = SAFE_MARGIN - box.x; else if (how === "right") dx = size.width - SAFE_MARGIN - (box.x + box.width); else if (how === "center") dx = size.width / 2 - (box.x + box.width / 2);
  else if (how === "top") dy = SAFE_MARGIN - box.y; else if (how === "bottom") dy = size.height - SAFE_MARGIN - (box.y + box.height); else dy = size.height / 2 - (box.y + box.height / 2);
  return shift(layout, id, Math.round(dx), Math.round(dy));
}

function shift(layout: SlideLayout, id: string, dx: number, dy: number): SlideLayout {
  const el = layout.elements.find((e) => e.id === id);
  if (!el || el.kind === "shade") return layout;
  const size = canvasOf(layout);
  const cx = (v: number) => Math.max(-200, Math.min(size.width + 200, Math.round(v)));
  const cy = (v: number) => Math.max(-200, Math.min(size.height + 200, Math.round(v)));
  if (el.kind === "circle") return updateLayoutElement(layout, id, { cx: cx(el.cx + dx), cy: cy(el.cy + dy) });
  return updateLayoutElement(layout, id, { x: cx(el.x + dx), y: cy(el.y + dy) });
}

// ------------------------------------------------------------------ snapping

export type Guide = { axis: "x" | "y"; at: number };
export type SnapOptions = { threshold?: number; grid?: number | null; enabled?: boolean };

/**
 * Snap a box that is being moved: to the slide centre, the safe margins, the edges and centres of the other layers, and
 * (optionally) a grid. Returns the correction to add to the move and the guide lines to draw. Pure.
 */
export function snapBox(box: ElementBox, others: ElementBox[], size: CanvasSize, o: SnapOptions = {}): { dx: number; dy: number; guides: Guide[] } {
  if (o.enabled === false) return { dx: 0, dy: 0, guides: [] };
  const t = o.threshold ?? 8;
  const xs: number[] = [SAFE_MARGIN, size.width / 2, size.width - SAFE_MARGIN, 0, size.width];
  const ys: number[] = [SAFE_MARGIN, size.height / 2, size.height - SAFE_MARGIN, 0, size.height];
  for (const b of others) { xs.push(b.x, b.x + b.width / 2, b.x + b.width); ys.push(b.y, b.y + b.height / 2, b.y + b.height); }
  const mine = (b: ElementBox, axis: "x" | "y") => (axis === "x" ? [b.x, b.x + b.width / 2, b.x + b.width] : [b.y, b.y + b.height / 2, b.y + b.height]);
  const best = (axis: "x" | "y", targets: number[]) => {
    let pick: { d: number; at: number } | null = null;
    for (const m of mine(box, axis)) for (const tg of targets) { const d = tg - m; if (Math.abs(d) <= t && (!pick || Math.abs(d) < Math.abs(pick.d))) pick = { d, at: tg }; }
    if (!pick && o.grid) {
      const g = o.grid, start = axis === "x" ? box.x : box.y, d = Math.round(start / g) * g - start;
      if (Math.abs(d) <= t) pick = { d, at: start + d };
    }
    return pick;
  };
  const px = best("x", xs), py = best("y", ys);
  return { dx: px?.d ?? 0, dy: py?.d ?? 0, guides: [...(px ? [{ axis: "x" as const, at: px.at }] : []), ...(py ? [{ axis: "y" as const, at: py.at }] : [])] };
}

/** Move by a delta with snapping applied; the dragged layer is excluded from the snap targets. */
export function moveSnapped(layout: SlideLayout, id: string, dx: number, dy: number, o: SnapOptions = {}): { layout: SlideLayout; guides: Guide[] } {
  const el = layout.elements.find((e) => e.id === id);
  if (!el || el.kind === "shade") return { layout, guides: [] };
  const size = canvasOf(layout);
  const moved = shift(layout, id, dx, dy);
  const me = moved.elements.find((e) => e.id === id)!;
  const others = layout.elements.filter((e) => e.id !== id && e.kind !== "shade" && !e.hidden).map((e) => elementBox(e, size)).filter((b) => !(b.width >= size.width && b.height >= size.height));
  const s = snapBox(elementBox(me, size), others, size, o);
  return { layout: s.dx || s.dy ? shift(moved, id, s.dx, s.dy) : moved, guides: s.guides };
}

// ------------------------------------------------------------------ history (undo / redo over the whole deck)

export type History<T> = { past: T[]; present: T; future: T[] };
export const historyOf = <T,>(present: T): History<T> => ({ past: [], present, future: [] });
/** Replace the present without recording (live drag); finish the gesture with `commit`. */
export const live = <T,>(h: History<T>, next: T): History<T> => ({ ...h, present: next });
/** Record `base` (the state before the gesture) and make `next` the present. No-op when nothing changed. */
export function commit<T>(h: History<T>, base: T, next: T): History<T> {
  if (JSON.stringify(base) === JSON.stringify(next)) return { ...h, present: next };
  return { past: [...h.past, base].slice(-MAX_HISTORY), present: next, future: [] };
}
export const edit = <T,>(h: History<T>, next: T): History<T> => commit(h, h.present, next);
export const canUndo = <T,>(h: History<T>) => h.past.length > 0;
export const canRedo = <T,>(h: History<T>) => h.future.length > 0;
export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past[h.past.length - 1]!, future: [h.present, ...h.future].slice(0, MAX_HISTORY) };
}
export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present].slice(-MAX_HISTORY), present: h.future[0]!, future: h.future.slice(1) };
}

/** True when two decks are the same document (key order does not matter). */
export const sameDeck = (a: SlideLayout[], b: SlideLayout[]) => JSON.stringify(a) === JSON.stringify(b);
export { SLIDE_WIDTH };
