import type { CanvasFormat } from '../carousel-layout';

const HEIGHT: Record<CanvasFormat, number> = { '4:5': 1350, '1:1': 1080, '9:16': 1920 };

/**
 * Vertical geometry of a slide format, expressed against the 4:5 design (1080×1350) the builders were drawn on.
 *
 * `dt` moves everything anchored to the top (header row, content top) and `db` everything anchored to the bottom (text bottom,
 * footer row). What lies between stretches linearly (`my`), so windows and plates take the extra height (or give back the missing
 * one) while text keeps its own size. 4:5 has both at 0: its numbers come out exactly as before.
 *
 * 9:16 (Stories) pushes the header under the app's top bar and the footer above its bottom bar (layout QA keeps 250 px free at both ends);
 * backgrounds, pictures and decoration may still bleed to the canvas edges.
 */
export type Geo = {
  format: CanvasFormat;
  width: number;
  height: number;
  /** Shift of top-anchored positions. */
  dt: number;
  /** Shift of bottom-anchored positions. */
  db: number;
  /** Stories-like canvas with app bars at both ends. */
  stories: boolean;
  /** Top and bottom of the area that is always visible (text, buttons, counters and logos stay inside it). */
  safeTop: number;
  safeBottom: number;
  /** A 4:5 design y in this format: top-anchored below it, bottom-anchored above it, stretched in between. */
  my: (y: number) => number;
  /** Top-anchored 4:5 y. */
  ty: (y: number) => number;
  /** Bottom-anchored 4:5 y. */
  by: (y: number) => number;
  /** A per-format constant: the 4:5 value is the original, the others are tuned by hand where a proportional change is not enough. */
  pick: <T>(v45: T, v11: T, v916: T) => T;
  /** Top edge of a hairline frame or a corner mark drawn at 4:5 y (kept clear of the app bar on a Stories canvas). */
  ft: (y: number) => number;
  /** Bottom edge of a hairline frame or a corner mark drawn at 4:5 y. */
  fb: (y: number) => number;
  /** A 4:5 height (a window, a plate) in this format: scaled by how much the middle zone grows or shrinks. */
  sy: (h: number) => number;
};

const TOP_ZONE = 176, BOTTOM_ZONE = 1170;
const SHIFTS: Record<CanvasFormat, { dt: number; db: number }> = { '4:5': { dt: 0, db: 0 }, '1:1': { dt: 0, db: -270 }, '9:16': { dt: 170, db: 400 } };

export function geoOf(format: CanvasFormat | undefined): Geo {
  const key = format ?? '4:5';
  const { dt, db } = SHIFTS[key];
  const my = (y: number) => y <= 0 ? y : y < TOP_ZONE ? y + dt : y > BOTTOM_ZONE ? y + db : y + dt + ((db - dt) * (y - TOP_ZONE)) / (BOTTOM_ZONE - TOP_ZONE);
  const stories = key === '9:16';
  return { format: key, width: 1080, height: HEIGHT[key], dt, db, stories, safeTop: stories ? 250 : 0, safeBottom: stories ? HEIGHT[key] - 250 : HEIGHT[key], my, ty: (y: number) => y + dt, by: (y: number) => y + db, sy: (h: number) => h * (1 + (db - dt) / (BOTTOM_ZONE - TOP_ZONE)), pick: <T,>(v45: T, v11: T, v916: T) => key === '1:1' ? v11 : key === '9:16' ? v916 : v45, ft: (y: number) => y + dt + (stories ? 30 : 0), fb: (y: number) => y + db - (stories ? 30 : 0) };
}

/** The format of a layout input or a canvas height. */
export const formatOfHeight = (height: number): CanvasFormat => (Object.keys(HEIGHT) as CanvasFormat[]).find(key => HEIGHT[key] === height) ?? '4:5';
