import type { Ctx } from './draw-util';
import type { Rect } from './types';

/** Export/preview frame: Reels/Stories 9:16, square 1:1, feed portrait 4:5, or whatever the source file is. */
export type FrameFormat = 'reel' | 'square' | 'portrait' | 'source';
/** `cover` crops the footage to fill the frame; `blur` keeps all of it over a blurred copy of itself. */
export type FrameFit = 'cover' | 'blur';
export type FrameSettings = { format: FrameFormat; fit: FrameFit; /** 0..1 position of the crop window along the overflowing axis. */ pan: number };

export const FRAME_FORMATS: FrameFormat[] = ['reel', 'portrait', 'square', 'source'];
export const DEFAULT_FRAME: FrameSettings = { format: 'source', fit: 'cover', pan: 0.5 };
export const FRAME_STORAGE_KEY = 'montage.frame.v1';

const FIXED_SIZE: Record<Exclude<FrameFormat, 'source'>, { w: number; h: number }> = {
  reel: { w: 1080, h: 1920 },
  portrait: { w: 1080, h: 1350 },
  square: { w: 1080, h: 1080 },
};

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function isFrameFormat(value: unknown): value is FrameFormat {
  return typeof value === 'string' && (FRAME_FORMATS as string[]).includes(value);
}

/** Validates untrusted (storage) input; anything unusable falls back to the default. */
export function normalizeFrame(value: unknown): FrameSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<FrameSettings>;
  return {
    format: isFrameFormat(v.format) ? v.format : DEFAULT_FRAME.format,
    fit: v.fit === 'blur' ? 'blur' : 'cover',
    pan: typeof v.pan === 'number' && Number.isFinite(v.pan) ? clamp(v.pan, 0, 1) : DEFAULT_FRAME.pan,
  };
}

/** Pixel size of the output. `source` keeps the file's own size (rounded to even numbers for H.264). */
export function frameSize(format: FrameFormat, srcW: number, srcH: number): { w: number; h: number } {
  if (format === 'source') return { w: even(srcW), h: even(srcH) };
  return FIXED_SIZE[format];
}

/** Destination rectangle for the footage. `cover` fills the frame and crops, `contain` shows everything. */
export function placeVideo(mode: 'cover' | 'contain', srcW: number, srcH: number, W: number, H: number, pan = 0.5): { dx: number; dy: number; dw: number; dh: number } {
  const k = mode === 'cover' ? Math.max(W / srcW, H / srcH) : Math.min(W / srcW, H / srcH);
  const dw = srcW * k, dh = srcH * k;
  const p = clamp(pan, 0, 1);
  return { dx: mode === 'cover' ? (W - dw) * p : (W - dw) / 2, dy: mode === 'cover' ? (H - dh) * p : (H - dh) / 2, dw, dh };
}

/** True when cropping would remove (almost) nothing, so `blur` has nothing to show. */
export const sameAspect = (srcW: number, srcH: number, W: number, H: number) => Math.abs(srcW / srcH - W / H) < 0.01;

/** Scales a rectangle about the centre of the frame (the footage punch-in). */
export function scaleAboutCentre(r: { dx: number; dy: number; dw: number; dh: number }, W: number, H: number, scale: number) {
  const cx = W / 2, cy = H / 2;
  return { dx: cx + (r.dx - cx) * scale, dy: cy + (r.dy - cy) * scale, dw: r.dw * scale, dh: r.dh * scale };
}

type DrawRect = { dx: number; dy: number; dw: number; dh: number };

/** Scales a rectangle about a point of the frame (px): that point stays where it is while the rest grows away from it (the punch-in on a face or a product). */
export function scaleAboutPoint(r: DrawRect, px: number, py: number, scale: number): DrawRect {
  return { dx: px + (r.dx - px) * scale, dy: py + (r.dy - py) * scale, dw: r.dw * scale, dh: r.dh * scale };
}

/** Moves a rectangle the shortest way so that it covers the whole frame (never an empty edge). A rectangle already covering it is returned as it is. */
export function coverFrame(r: DrawRect, W: number, H: number): DrawRect {
  const axis = (pos: number, size: number, span: number) => size <= span ? (span - size) / 2 : Math.min(0, Math.max(span - size, pos));
  return { dx: axis(r.dx, r.dw, W), dy: axis(r.dy, r.dh, H), dw: r.dw, dh: r.dh };
}

/**
 * Where the footage goes for a zoom of `zoom` (>= 1) at `focus` (a point of the FOOTAGE, 0..1 of the source picture; none = the centre of the frame).
 * The focus stays at the screen position it has before the zoom (clamped into the frame when the crop hides it) and the result is moved, if at all,
 * so that a covering picture still covers the frame: a zoom never shows an empty edge. Without a focus this is exactly scaleAboutCentre.
 */
export function zoomPlacement(base: DrawRect, W: number, H: number, zoom: number, focus?: { x: number; y: number }, covers = true): DrawRect {
  if (!focus) return scaleAboutCentre(base, W, H, zoom);
  const px = Math.min(W, Math.max(0, base.dx + Math.min(1, Math.max(0, focus.x)) * base.dw));
  const py = Math.min(H, Math.max(0, base.dy + Math.min(1, Math.max(0, focus.y)) * base.dh));
  const zoomed = scaleAboutPoint(base, px, py, zoom);
  return covers ? coverFrame(zoomed, W, H) : zoomed;
}

export type SafeInsets = { top: number; bottom: number; side: number };

/**
 * Share of the frame kept free of captions and callouts so Reels/Stories chrome
 * (account name, caption, buttons) and the feed grid crop do not cover them.
 */
export function safeInsets(format: FrameFormat, W: number, H: number): SafeInsets {
  if (format === 'reel') return { top: 0.14, bottom: 0.2, side: 0.06 };
  if (format === 'portrait') return { top: 0.05, bottom: 0.08, side: 0.05 };
  if (format === 'square') return { top: 0.05, bottom: 0.05, side: 0.05 };
  const ratio = W / H;
  if (ratio <= 0.6) return safeInsets('reel', W, H);
  if (ratio <= 0.85) return safeInsets('portrait', W, H);
  return { top: 0.05, bottom: 0.06, side: 0.05 };
}

/** The central area where text may live, in canvas pixels. */
export function safeRect(format: FrameFormat, W: number, H: number): Rect {
  const s = safeInsets(format, W, H);
  return { x: W * s.side, y: H * s.top, w: W * (1 - 2 * s.side), h: H * (1 - s.top - s.bottom) };
}

/** Moves `rect` the shortest way into `bounds`; a rect larger than the bounds is pinned to the top-left. Returns the shift. */
export function shiftIntoBounds(rect: Rect, bounds: Rect): { dx: number; dy: number } {
  const axis = (pos: number, size: number, lo: number, span: number) => size >= span ? lo - pos : clamp(pos, lo, lo + span - size) - pos;
  return { dx: axis(rect.x, rect.w, bounds.x, bounds.w), dy: axis(rect.y, rect.h, bounds.y, bounds.h) };
}

/**
 * Paints the footage (via `draw`) into the frame: cover-crop, or contained over a blurred copy.
 * Shared by the live preview and the export so both show the same picture.
 */
export function drawFootage(ctx: Ctx, draw: (r: { dx: number; dy: number; dw: number; dh: number }) => void, srcW: number, srcH: number, W: number, H: number, frame: FrameSettings, zoom = 1, focus?: { x: number; y: number }) {
  if (frame.fit === 'blur' && !sameAspect(srcW, srcH, W, H)) {
    const bg = scaleAboutCentre(placeVideo('cover', srcW, srcH, W, H), W, H, 1.12);
    ctx.save();
    if ('filter' in ctx) (ctx as CanvasRenderingContext2D).filter = `blur(${Math.round(Math.max(W, H) / 40)}px)`;
    draw(bg);
    ctx.restore();
    ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fillRect(0, 0, W, H);
    draw(zoomPlacement(placeVideo('contain', srcW, srcH, W, H), W, H, zoom, focus, false));
    return;
  }
  draw(zoomPlacement(placeVideo('cover', srcW, srcH, W, H, frame.pan), W, H, zoom, focus));
}
