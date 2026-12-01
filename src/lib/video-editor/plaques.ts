/**
 * Hand edits of Claude's plaques (animated overlays) on the timeline: the font of one plaque and its position dragged on the preview.
 * Pure functions on the montage project. The offset is stored in fractions of the frame, so the preview, the sandbox layer and the
 * MP4 export all place the plaque in the same spot. `box` (where the plaque really paints) and `layer` move together with it, because
 * the captions step aside from `box` (compose.ts `coveredByAnim`) and the caption-band check reads it.
 */
import { BUNDLED_FONTS } from "@/lib/content/editor/fonts-catalog";
import type { MontageAnim, Overlay, OverlayKind, Rect } from "@/lib/montage/types";

/** A plaque kind the person can add by hand. No final card: reels end on the live frame or the last phrase (owner rule). */
export const ADDABLE_KINDS = ["hook", "price", "stat", "iconlabel", "list", "scene"] as const satisfies readonly OverlayKind[];
export type AddableKind = (typeof ADDABLE_KINDS)[number];
export const isAddableKind = (k: string): k is AddableKind => (ADDABLE_KINDS as readonly string[]).includes(k);

export const KIND_LABEL: Record<OverlayKind, string> = { hook: "Заголовок", price: "Цена", stat: "Цифра", endcard: "Финальная карточка", scene: "Сцена", iconlabel: "Иконка с подписью", list: "Список" };
export const KIND_HINT: Record<AddableKind, string> = {
  hook: "Крупный заголовок", price: "Цена с подписью", stat: "Крупная цифра", iconlabel: "Иконка и короткая подпись", list: "До трёх пунктов", scene: "Схема с подписью",
};

/** Where and how long a new plaque of the kind sits, and its first text. `at` is the source time (the playhead). */
export function newPlaque(kind: AddableKind, at: number, duration: number): Omit<Overlay, "id"> {
  const start = Math.max(0, Math.min(at, Math.max(0, duration - 1.5)));
  const hold = kind === "scene" || kind === "list" ? 4 : 2.4;
  return {
    kind, start, end: Math.min(duration, start + hold), x: kind === "hook" ? 0.08 : 0.5, y: kind === "hook" ? 0.1 : 0.4,
    text: kind === "hook" ? "ЗАГОЛОВОК\nВторая строка" : "Текст",
  };
}

const bundledFamily = (f: string | undefined) => BUNDLED_FONTS.find((b) => b.family === f)?.family;
const round = (n: number) => Math.round(n * 1e5) / 1e5;
const shift = (r: Rect | undefined, dx: number, dy: number): Rect | undefined => (r ? { ...r, x: round(r.x + dx), y: round(r.y + dy) } : r);

/** Works on the editor project and on the stored document alike (both carry `anims`). */
type WithAnims = { anims?: MontageAnim[] };
const patchAnim = <T extends WithAnims>(p: T, name: string, fn: (a: MontageAnim) => MontageAnim): T => {
  const at = p.anims?.findIndex((a) => a.name === name) ?? -1;
  if (at < 0) return p;
  const next = fn(p.anims![at]);
  return next === p.anims![at] ? p : { ...p, anims: p.anims!.map((a, i) => (i === at ? next : a)) };
};

/** One plaque's own font (a bundled brand family); empty or an unknown name = back to the font Claude chose. */
export function setAnimFont<T extends WithAnims>(p: T, name: string, font: string | undefined): T {
  const family = bundledFamily(font);
  return patchAnim(p, name, (a) => {
    if (a.font === family) return a;
    const { font: _old, ...rest } = a; void _old;
    // the text may now be wider: the caption guard reads the whole declared layer until the plaque is measured again
    return { ...rest, ...(family ? { font: family } : {}), box: a.layer ?? a.box };
  });
}

/** Shift a plaque by (dx, dy) frame fractions; `box` and `layer` follow. */
export function moveAnim<T extends WithAnims>(p: T, name: string, dx: number, dy: number): T {
  if (!dx && !dy) return p;
  return patchAnim(p, name, (a) => {
    if (a.fullscreen) return a;
    const off = { x: round((a.offset?.x ?? 0) + dx), y: round((a.offset?.y ?? 0) + dy) };
    return { ...a, offset: off, box: shift(a.box, dx, dy), layer: shift(a.layer, dx, dy) };
  });
}

/** Back to the planned position. */
export function resetAnimOffset<T extends WithAnims>(p: T, name: string): T {
  return patchAnim(p, name, (a) => {
    if (!a.offset) return a;
    const { offset, ...rest } = a;
    return { ...rest, box: shift(a.box, -offset.x, -offset.y), layer: shift(a.layer, -offset.x, -offset.y) };
  });
}

/** The caption band as fractions of the frame height (from px of the output frame). */
export const bandFractions = (band: { top: number; height: number } | undefined, frameHeight: number): { y0: number; y1: number } | null =>
  band && frameHeight > 0 ? { y0: band.top / frameHeight, y1: (band.top + band.height) / frameHeight } : null;

/**
 * The part of a drag step the plaque may take. A plaque stays inside the frame and never moves into the caption band
 * (it stops at the band's edge); a plaque that already sits in the band (Claude flagged it) may move freely out of it.
 */
export function clampMove(box: Rect | undefined, d: { dx: number; dy: number }, band: { y0: number; y1: number } | null): { dx: number; dy: number } {
  if (!box) return d;
  let { dx, dy } = d;
  const inside = box.x >= -0.001 && box.x + box.w <= 1.001 && box.y >= -0.001 && box.y + box.h <= 1.001;
  if (inside) {
    dx = Math.max(-box.x, Math.min(1 - box.x - box.w, dx));
    dy = Math.max(-box.y, Math.min(1 - box.y - box.h, dy));
  }
  if (band) {
    const top = box.y, bottom = box.y + box.h;
    if (bottom <= band.y0 + 1e-6) dy = Math.min(dy, band.y0 - bottom);
    else if (top >= band.y1 - 1e-6) dy = Math.max(dy, band.y1 - top);
  }
  return { dx, dy };
}

/** Does the plaque reach into the caption band (frame fractions)? */
export const touchesBand = (box: Rect | undefined, band: { y0: number; y1: number } | null): boolean =>
  Boolean(box && band && box.y < band.y1 && box.y + box.h > band.y0);

/** After Claude rebuilt the plaques (a revision), the fonts the owner picked stay with their plaques (the move is already in the plan). */
export function keepFonts(before: readonly MontageAnim[] | undefined, next: MontageAnim[] | undefined): MontageAnim[] | undefined {
  const fonts = new Map((before ?? []).filter((a) => a.font).map((a) => [a.name, a.font!]));
  return fonts.size ? next?.map((a) => (fonts.has(a.name) ? { ...a, font: fonts.get(a.name) } : a)) : next;
}

/** Fonts a plaque can be set to: the app's bundled families, grouped by character. */
export const FONT_GROUPS = [
  { id: "own", label: "Шрифт бренда" }, { id: "sans", label: "Без засечек" }, { id: "serif", label: "С засечками" }, { id: "display", label: "Заголовочные" },
] as const;
export const plaqueFontOptions = () => BUNDLED_FONTS.map((f) => ({ family: f.family, group: f.kind }));
