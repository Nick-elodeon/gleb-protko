import { clamp01, easeOut } from './draw-util';
import type { Zoom } from './types';

export const MAX_ZOOM = 1.05;

/** MG8 PUNCH (owner decision 2026-12-03, MONTAGE-GENRES §8.1): a jump-zoom of 1.10..1.15 with a focus point, at most once per 4 s, only for the genres of PUNCH_GENRES (claude/plan.ts). */
export const PUNCH_MIN = 1.10;
export const PUNCH_MAX = 1.15;
/** How long the picture takes to come back after a punch (the entry is instant). */
export const PUNCH_RELEASE = 0.3;

/** A punch zoom is a jump-zoom: `snap` is what marks it (a smooth push never has it). */
export const isPunchZoom = (z: Zoom | Pick<Zoom, 'snap'>) => z.snap === true;

/**
 * MG8 (owner 2026-12-03: «если у исходника качество плохое, не надо приближать так сильно»).
 * Plans keep their 1.02..1.05 push-ins (the plan prompt is unchanged); the renderer stretches that push by the source's
 * own sharpness: 4K/1440p (short side ≥ 1440) up to 1.15, Full HD (≥ 1080) up to 1.10, anything softer stays at 1.05.
 */
export function zoomLimit(srcW: number, srcH: number): number {
  const short = Math.min(srcW, srcH);
  if (!Number.isFinite(short) || short <= 0) return MAX_ZOOM;
  if (short >= 1440) return 1.15;
  if (short >= 1080) return 1.10;
  return MAX_ZOOM;
}

/** Focus of a zoom as a point of the footage (0..1); anything unusable is the centre. */
export function clampFocus(focus: { x?: unknown; y?: unknown } | null | undefined): { x: number; y: number } {
  const one = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5;
  return { x: one(focus?.x), y: one(focus?.y) };
}

/**
 * What the footage looks like at time t: the scale and, when the zoom that dominates has one, the focus point.
 * Smooth zooms ease in and out and are stretched by `limit` (unchanged since before MG8). A punch (`snap`) is at full
 * scale from its first frame and eases out over PUNCH_RELEASE at its end; its scale is clamped to PUNCH_MAX and is NOT stretched by `limit`
 * (it is already the strong move, and whether a video gets one is decided by the plan, not by the file).
 */
export function zoomAt(t: number, zooms: Zoom[], limit = MAX_ZOOM): { scale: number; focus?: { x: number; y: number } } {
  const gain = (Math.min(Math.max(limit, MAX_ZOOM), 1.15) - 1) / (MAX_ZOOM - 1);
  let scale = 1;
  let focus: { x: number; y: number } | undefined;
  for (const z of zooms) {
    if (t < z.start || t >= z.end) continue;
    let s: number;
    if (isPunchZoom(z)) {
      const k = easeOut(clamp01((z.end - t) / PUNCH_RELEASE));
      s = 1 + (Math.min(Math.max(z.scale, 1), PUNCH_MAX) - 1) * k;
    } else {
      const k = Math.min(easeOut(clamp01((t - z.start) / 0.45)), easeOut(clamp01((z.end - t) / 0.45)));
      s = 1 + (Math.min(z.scale, MAX_ZOOM) - 1) * gain * k;
    }
    if (s > scale) { scale = s; focus = z.focus ? clampFocus(z.focus) : undefined; }
  }
  return { scale, ...(focus ? { focus } : {}) };
}

/** Smooth scale of the footage at time t: eases in and out of each zoom range. `limit` (from zoomLimit) maps the plan's 1.05 onto the source's allowed push. */
export function zoomScale(t: number, zooms: Zoom[], limit = MAX_ZOOM): number {
  return zoomAt(t, zooms, limit).scale;
}

/** What the preview and the export both hand to drawFootage, so the two can never disagree: the zoom factor and the focus (a point of the footage) at source time t. */
export function footageZoom(t: number, zooms: Zoom[], srcW: number, srcH: number) {
  const { scale, focus } = zoomAt(t, zooms, zoomLimit(srcW, srcH));
  return { zoom: scale, focus };
}

/** Destination rectangle for drawing the video frame scaled around the centre. */
export function zoomRect(W: number, H: number, scale: number) {
  return { dx: (W - W * scale) / 2, dy: (H - H * scale) / 2, dw: W * scale, dh: H * scale };
}
