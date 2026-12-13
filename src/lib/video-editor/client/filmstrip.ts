/**
 * Thumbnails and the sound wave of the main clip for the timeline's «Видео» row (owner 13.12). Light on a 2-core laptop:
 *  — thumbnails come from a second, hidden video element, one seek at a time, only for what the row shows (the visible ones first),
 *    small (48 px high), cached per source for the whole visit;
 *  — the wave is a peak per 1/100 s computed once per decoded sound.
 */

/** Seconds between two cached thumbnails for a clip: about 1 s, never more than `max` thumbnails. Pure. */
export function thumbStep(duration: number, max = 240): number {
  if (!(duration > 0)) return 1;
  return Math.max(1, Math.ceil((duration / max) * 10) / 10);
}
/** The cached thumbnail that stands for source second `t`. Pure. */
export const thumbIndex = (t: number, step: number) => Math.max(0, Math.floor(t / step));

export const PEAKS_PER_SEC = 100;
/** Peak level per 1/100 s of the sound (0..1, the louder channel). Pure. */
export function wavePeaks(a: { channels: Float32Array[]; rate: number; seconds: number }): Float32Array {
  const n = Math.max(1, Math.ceil(a.seconds * PEAKS_PER_SEC));
  const out = new Float32Array(n);
  const per = a.rate / PEAKS_PER_SEC;
  for (const ch of a.channels.slice(0, 2)) {
    for (let i = 0; i < n; i++) {
      const s0 = Math.floor(i * per), s1 = Math.min(ch.length, Math.floor((i + 1) * per));
      let m = out[i];
      // every 4th sample is enough for a picture 40 px high
      for (let s = s0; s < s1; s += 4) { const v = ch[s] < 0 ? -ch[s] : ch[s]; if (v > m) m = v; }
      out[i] = m;
    }
  }
  return out;
}

const THUMB_H = 48;

/** Thumbnails of one source (a blob URL of the file or the server stream), made on request in the background. */
export class Filmstrip {
  readonly step: number;
  readonly count: number;
  aspect = 9 / 16;
  private shots = new Map<number, CanvasImageSource>();
  private queue: number[] = [];
  private running = false;
  private dead = false;
  private video: HTMLVideoElement | null = null;
  private listeners = new Set<() => void>();

  constructor(readonly url: string, readonly duration: number) {
    this.step = thumbStep(duration);
    this.count = Math.max(1, Math.ceil(duration / this.step));
  }
  get(i: number): CanvasImageSource | null { return this.shots.get(i) ?? null; }
  onChange(fn: () => void): () => void { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  /** Indices the row shows now: they go to the front of the queue. */
  want(indices: readonly number[]) {
    const fresh = indices.filter((i) => i >= 0 && i < this.count && !this.shots.has(i));
    if (!fresh.length) return;
    const set = new Set(fresh);
    this.queue = [...fresh, ...this.queue.filter((i) => !set.has(i))].slice(0, 400);
    if (!this.running) void this.run();
  }
  dispose() {
    this.dead = true;
    this.queue = [];
    this.listeners.clear();
    if (this.video) { this.video.removeAttribute("src"); this.video.load(); this.video = null; }
  }
  private async open(): Promise<HTMLVideoElement | null> {
    if (this.video) return this.video;
    const v = document.createElement("video");
    v.muted = true; v.preload = "auto"; v.playsInline = true; v.crossOrigin = "anonymous";
    v.src = this.url;
    const ok = await new Promise<boolean>((resolve) => {
      const done = (r: boolean) => { v.onloadeddata = null; v.onerror = null; resolve(r); };
      v.onloadeddata = () => done(true);
      v.onerror = () => done(false);
      setTimeout(() => done(v.readyState >= 2), 20_000);
    });
    if (!ok || this.dead) return null;
    if (v.videoWidth && v.videoHeight) this.aspect = v.videoWidth / v.videoHeight;
    this.video = v;
    return v;
  }
  private async run() {
    this.running = true;
    try {
      const v = await this.open();
      if (!v) return;
      while (!this.dead && this.queue.length) {
        const i = this.queue.shift()!;
        if (this.shots.has(i)) continue;
        const t = Math.min(this.duration - 0.05, (i + 0.5) * this.step);
        const seeked = await new Promise<boolean>((resolve) => {
          const done = (r: boolean) => { v.onseeked = null; resolve(r); };
          v.onseeked = () => done(true);
          setTimeout(() => done(false), 4000);
          v.currentTime = Math.max(0, t);
        });
        if (this.dead) return;
        if (seeked) {
          const c = document.createElement("canvas");
          c.height = THUMB_H; c.width = Math.max(8, Math.round(THUMB_H * this.aspect));
          try { c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height); this.shots.set(i, c); } catch { /* a frame the browser will not draw */ }
          for (const l of this.listeners) l();
        }
        // breathe between seeks: the player and the page stay smooth
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally { this.running = false; }
  }
}

const strips = new Map<string, Filmstrip>();
/** The strip of a source, shared by every timeline of the page; a new source drops the old one. */
export function filmstripFor(url: string, duration: number): Filmstrip {
  const k = `${url}#${duration.toFixed(2)}`;
  let s = strips.get(k);
  if (!s) {
    for (const [key, old] of strips) { old.dispose(); strips.delete(key); }
    s = new Filmstrip(url, duration);
    strips.set(k, s);
  }
  return s;
}
