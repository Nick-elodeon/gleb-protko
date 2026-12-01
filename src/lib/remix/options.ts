import type { SourceAnalysis } from './analysis';
import type { RenderSegment } from './render-plan';
import { rebuildPlan, wordsForSegments, type Recipe, type VariantPlan } from './variants';
import { cutsInsidePhrases } from './phrases';

/**
 * What the person chooses before the versions are built. Every option is a REAL edit of the company's own video:
 * which titles to show, in which order the scenes run, whether long pauses are cut out, which of the three formats to build.
 * None of them touches the picture or the sound of a frame (no speed, crop, noise, mirror: see render-plan.ts).
 * Stored in `remix_runs.options`; the worker reads it back with `parseRemixOptions`.
 */
export type RemixOptions = {
  /** Which formats to build: A loop 7-9 s, B result first 15-20 s, C story ~30 s. At least two, so the versions can differ. */
  recipes: Recipe[];
  /** Titles from the video's own speech: auto = the recipe decides, on = every version, off = none. */
  captions: 'auto' | 'on' | 'off';
  /** auto = the recipe decides (B shows the result first); original = scenes always run in the order they were filmed. */
  order: 'auto' | 'original';
  /** keep = natural pauses stay; trim = pauses longer than 0.7 s inside a version are shortened to 0.4 s (a normal cut, not a speed change). */
  pauses: 'keep' | 'trim';
};

export const ALL_RECIPES: readonly Recipe[] = ['A', 'B', 'C'];
export const DEFAULT_REMIX_OPTIONS: RemixOptions = { recipes: ['A', 'B', 'C'], captions: 'auto', order: 'auto', pauses: 'keep' };

const isRecipe = (value: unknown): value is Recipe => value === 'A' || value === 'B' || value === 'C';

/** Tolerant reader for stored JSON: anything unknown falls back to the default, so an old or damaged row never blocks a build. */
export function parseRemixOptions(value: unknown): RemixOptions {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const recipes = Array.isArray(raw.recipes) ? ALL_RECIPES.filter(recipe => (raw.recipes as unknown[]).includes(recipe)) : [];
  return {
    recipes: recipes.length >= 2 ? [...recipes] : [...DEFAULT_REMIX_OPTIONS.recipes],
    captions: raw.captions === 'on' || raw.captions === 'off' ? raw.captions : 'auto',
    order: raw.order === 'original' ? 'original' : 'auto',
    pauses: raw.pauses === 'trim' ? 'trim' : 'keep',
  };
}
export { isRecipe };

export const PAUSE_MIN_SEC = 0.7;
export const PAUSE_KEEP_SEC = 0.2;
export const MIN_PIECE_SEC = 1;
export const MAX_SEGMENTS = 8;
const r2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Cuts the middle out of long pauses INSIDE each segment: a pause of P seconds keeps 0.2 s on both sides. Never touches the first or the
 * last moment of a segment, never leaves a piece shorter than 1 s, never makes more than 8 pieces per version (each piece is one ffmpeg input).
 */
export function trimPausesInSegments(segments: RenderSegment[], silences: RenderSegment[]): { segments: RenderSegment[]; removedSec: number } {
  const long = silences.filter(s => s.end - s.start >= PAUSE_MIN_SEC).sort((x, y) => (y.end - y.start) - (x.end - x.start));
  const cuts: RenderSegment[] = [];
  const pieces = () => segments.reduce((sum, seg) => sum + 1 + cuts.filter(c => c.start > seg.start && c.end < seg.end).length, 0);
  for (const silence of long) {
    const cut = { start: r2(silence.start + PAUSE_KEEP_SEC), end: r2(silence.end - PAUSE_KEEP_SEC) };
    const host = segments.find(seg => cut.start >= seg.start + MIN_PIECE_SEC && cut.end <= seg.end - MIN_PIECE_SEC);
    if (!host || pieces() >= MAX_SEGMENTS) continue;
    const inHost = cuts.filter(c => c.start > host.start && c.end < host.end);
    // The piece on each side of the new cut must stay at least MIN_PIECE_SEC long next to the cuts already made.
    const before = Math.max(host.start, ...inHost.filter(c => c.end <= cut.start).map(c => c.end));
    const after = Math.min(host.end, ...inHost.filter(c => c.start >= cut.end).map(c => c.start));
    if (cut.start - before < MIN_PIECE_SEC || after - cut.end < MIN_PIECE_SEC || inHost.some(c => c.start < cut.end && c.end > cut.start)) continue;
    cuts.push(cut);
  }
  if (!cuts.length) return { segments, removedSec: 0 };
  const out: RenderSegment[] = [];
  for (const seg of segments) {
    let from = seg.start;
    for (const cut of cuts.filter(c => c.start > seg.start && c.end < seg.end).sort((x, y) => x.start - y.start)) { out.push({ start: from, end: cut.start }); from = cut.end; }
    out.push({ start: from, end: seg.end });
  }
  return { segments: out, removedSec: r2(cuts.reduce((sum, c) => sum + (c.end - c.start), 0)) };
}

/** Applies the person's options to the planner's plans. The result still goes through selectDistinct / the render guard, like any plan. */
export function applyRemixOptions(plans: VariantPlan[], analysis: SourceAnalysis, options: RemixOptions): VariantPlan[] {
  return plans.filter(plan => options.recipes.includes(plan.recipe)).map(plan => {
    let segments = plan.segments;
    let captions = plan.captions;
    if (options.captions === 'off') captions = false;
    if (options.captions === 'on') captions = wordsForSegments(analysis.words, segments).length > 0 || plan.captions;
    if (options.order === 'original') segments = [...segments].sort((x, y) => x.start - y.start);
    let removed = 0;
    if (options.pauses === 'trim') {
      const cut = trimPausesInSegments(segments, analysis.silences);
      // A pause is a gap between phrases, so a trimmed piece still starts and ends on a pause; checked anyway, the untrimmed plan wins otherwise.
      if (!cutsInsidePhrases(cut.segments, analysis.phrases).length) { segments = cut.segments; removed = cut.removedSec; }
    }
    const changed = captions !== plan.captions || segments !== plan.segments;
    if (!changed) return plan;
    // Captions can only be shown where there are words; a version with no words stays without them.
    const withCaptions = captions && wordsForSegments(analysis.words, segments).length > 0;
    return rebuildPlan(plan, segments, { captions: withCaptions }, removed > 0 ? [{ code: 'pauses', value: Math.round(removed * 10) / 10 }] : [], options.pauses === 'trim' && removed > 0 ? `pauses trimmed by ${removed}s` : undefined);
  });
}
