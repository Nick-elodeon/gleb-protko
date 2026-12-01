/** Seeded randomness: the same seed always draws the same shapes and choices (deterministic across server and browser). */

export function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** 53-bit-ish hash of a string as an unsigned 32-bit integer (for seeding). */
export function seedNumber(text: string): number {
  return parseInt(fnv1a(text), 16) >>> 0;
}

/** mulberry32 */
export class Rng {
  private state: number;
  constructor(seed: number | string) { this.state = (typeof seed === 'string' ? seedNumber(seed) : seed) >>> 0; }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number) { return min + (max - min) * this.next(); }
  int(min: number, max: number) { return Math.floor(this.range(min, max + 1)); }
  pick<T>(items: readonly T[]): T { return items[Math.min(items.length - 1, Math.floor(this.next() * items.length))]; }
  chance(p: number) { return this.next() < p; }
  /** Weighted pick: `weight` returns a non-negative weight per item. */
  weighted<T>(items: readonly T[], weight: (item: T) => number): T {
    const weights = items.map(item => Math.max(0, weight(item)));
    const total = weights.reduce((a, b) => a + b, 0);
    if (total <= 0) return this.pick(items);
    let at = this.next() * total;
    for (let i = 0; i < items.length; i++) { at -= weights[i]; if (at <= 0) return items[i]; }
    return items[items.length - 1];
  }
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(this.next() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  }
  fork(label: string) { return new Rng(seedNumber(`${this.state}:${label}`)); }
}
