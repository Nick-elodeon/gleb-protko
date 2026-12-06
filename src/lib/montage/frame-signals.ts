/**
 * MONTAGE-GENRES §4.2 `sceneRate`: how often the picture changes, measured locally from dense small stills
 * (one per second, 160 px wide, at most 60). Nothing here leaves the browser; only the resulting number is sent.
 */
export const SCENE_SAMPLE_WIDTH = 160;
export const SCENE_MAX_SAMPLES = 60;
/** a histogram distance (0..1) above this between neighbours counts as a cut or a change of scene */
export const SCENE_CUT_THRESHOLD = 0.32;
const BINS = 16;

/** 16-bin luma histogram of RGBA pixels, normalised to sum 1 */
export function lumaHistogram(rgba: ArrayLike<number>): number[] {
  const hist = new Array<number>(BINS).fill(0);
  const pixels = Math.floor(rgba.length / 4);
  if (!pixels) return hist;
  for (let i = 0; i < pixels; i++) {
    const luma = 0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2];
    hist[Math.min(BINS - 1, Math.floor(luma / 256 * BINS))]++;
  }
  return hist.map(n => n / pixels);
}

/** half the L1 distance of two normalised histograms: 0 = same picture statistics, 1 = nothing in common */
export const histogramDistance = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - (b[i] ?? 0)), 0) / 2;

/** Cuts per minute and mean change from the distances between consecutive samples taken `stepSec` apart. */
export function sceneStats(distances: number[], stepSec: number): { sceneRate: number; motion: number } {
  if (!distances.length || stepSec <= 0) return { sceneRate: 0, motion: 0 };
  const cuts = distances.filter(d => d > SCENE_CUT_THRESHOLD).length;
  const minutes = (distances.length * stepSec) / 60;
  return { sceneRate: +(cuts / Math.max(minutes, 1 / 60)).toFixed(1), motion: +(distances.reduce((a, b) => a + b, 0) / distances.length).toFixed(3) };
}

/** Times of the samples: one per second, thinned to at most `max`, away from the very first and last frame. */
export function sceneSampleTimes(durationSec: number, max = SCENE_MAX_SAMPLES): number[] {
  if (!(durationSec > 1)) return [];
  const count = Math.min(max, Math.max(2, Math.floor(durationSec)));
  const step = (durationSec - 0.2) / count;
  return Array.from({ length: count }, (_, i) => +(0.1 + (i + 0.5) * step).toFixed(2));
}

/** Browser only. Resolves null when the video cannot be sampled (the detector then simply has no scene signal). */
export async function measureSceneRate(url: string, durationSec: number, signal?: AbortSignal): Promise<{ sceneRate: number; motion: number } | null> {
  const times = sceneSampleTimes(durationSec);
  if (times.length < 2 || typeof document === 'undefined') return null;
  const video = document.createElement('video');
  try {
    video.muted = true; video.preload = 'auto'; video.src = url;
    await new Promise<void>((ok, fail) => { video.onloadeddata = () => ok(); video.onerror = () => fail(new Error('video')); });
    const canvas = document.createElement('canvas');
    canvas.width = SCENE_SAMPLE_WIDTH; canvas.height = Math.max(8, Math.round(SCENE_SAMPLE_WIDTH * video.videoHeight / Math.max(1, video.videoWidth)));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const histograms: number[][] = [];
    for (const t of times) {
      if (signal?.aborted) return null;
      await new Promise<void>(ok => { video.onseeked = () => ok(); video.currentTime = t; });
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      histograms.push(lumaHistogram(ctx.getImageData(0, 0, canvas.width, canvas.height).data));
    }
    const distances = histograms.slice(1).map((h, i) => histogramDistance(histograms[i], h));
    return sceneStats(distances, (times[1] - times[0]) || 1);
  } catch { return null; }
  finally { video.removeAttribute('src'); video.load(); }
}
