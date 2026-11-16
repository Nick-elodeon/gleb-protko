import { clamp01, easeOut } from './draw-util';
import type { Zoom } from './types';

export const MAX_ZOOM = 1.05;

/** Smooth scale of the footage at time t: eases in and out of each zoom range. */
export function zoomScale(t: number, zooms: Zoom[]): number {
  let scale = 1;
  for (const z of zooms) {
    if (t < z.start || t >= z.end) continue;
    const k = Math.min(easeOut(clamp01((t - z.start) / 0.45)), easeOut(clamp01((z.end - t) / 0.45)));
    scale = Math.max(scale, 1 + (Math.min(z.scale, MAX_ZOOM) - 1) * k);
  }
  return scale;
}

/** Destination rectangle for drawing the video frame scaled around the centre. */
export function zoomRect(W: number, H: number, scale: number) {
  return { dx: (W - W * scale) / 2, dy: (H - H * scale) / 2, dw: W * scale, dh: H * scale };
}
