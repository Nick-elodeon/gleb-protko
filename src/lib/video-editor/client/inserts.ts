"use client";
/**
 * Own material over the montage («Свой материал»): photos and videos of the business's materials.
 * Preview: <img>/<video> elements from the pool (the video follows the playhead). Export: frames in step with the export
 * (photos as bitmaps; videos decoded once, sample by sample, as the export moves forward in source time).
 */
import type { MontageInsert } from "../doc";
import { insertAt } from "../timeline";

export const insertUrl = (x: Pick<MontageInsert, "assetId" | "kind">, full = false) => `/api/pool/${x.assetId}/${x.kind === "photo" && !full ? "preview" : "original"}`;

export type PreviewMedia = { el: HTMLImageElement | HTMLVideoElement; w: number; h: number; ready: boolean };

/** Elements for the preview, kept per asset; returns the cache (call again when the list changes). */
export function previewMedia(cache: Map<string, PreviewMedia>, inserts: readonly MontageInsert[] | undefined, onReady: () => void): Map<string, PreviewMedia> {
  const want = new Set((inserts ?? []).map((x) => x.assetId));
  for (const [id, m] of cache) if (!want.has(id)) { if (m.el instanceof HTMLVideoElement) { m.el.removeAttribute("src"); m.el.load(); } cache.delete(id); }
  for (const x of inserts ?? []) {
    if (cache.has(x.assetId)) continue;
    if (x.kind === "photo") {
      const img = new Image();
      const m: PreviewMedia = { el: img, w: 0, h: 0, ready: false };
      img.onload = () => { m.w = img.naturalWidth; m.h = img.naturalHeight; m.ready = true; onReady(); };
      img.src = insertUrl(x);
      cache.set(x.assetId, m);
    } else {
      const v = document.createElement("video");
      v.muted = true; v.playsInline = true; v.preload = "auto";
      const m: PreviewMedia = { el: v, w: 0, h: 0, ready: false };
      v.onloadeddata = () => { m.w = v.videoWidth; m.h = v.videoHeight; m.ready = true; onReady(); };
      v.src = insertUrl(x);
      cache.set(x.assetId, m);
    }
  }
  return cache;
}

/** The preview element to draw at source second `t` (the video is moved to its moment and plays along). */
export function previewFrame(cache: Map<string, PreviewMedia>, inserts: readonly MontageInsert[] | undefined, t: number, playing: boolean): PreviewMedia | null {
  const x = insertAt(inserts, t);
  // videos that are not on screen stop
  for (const y of inserts ?? []) if (y !== x) { const m = cache.get(y.assetId); if (m?.el instanceof HTMLVideoElement && !m.el.paused) m.el.pause(); }
  if (!x) return null;
  const m = cache.get(x.assetId);
  if (!m?.ready) return null;
  if (m.el instanceof HTMLVideoElement) {
    const dur = m.el.duration || Infinity;
    const want = Math.min(dur - 0.05, (x.from ?? 0) + (t - x.start));
    if (Math.abs(m.el.currentTime - want) > (playing ? 0.3 : 0.04)) m.el.currentTime = Math.max(0, want);
    if (playing && m.el.paused) void m.el.play().catch(() => undefined);
    if (!playing && !m.el.paused) m.el.pause();
  }
  return m;
}
