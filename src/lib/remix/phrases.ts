import { snapToPhrases } from '@/lib/video-editor/from-materials';
import type { RemixSegment } from './analysis';

/**
 * «Никогда не резать речь посреди фразы» for the remix. Phrases are the voiced spans of the audio joined over breaths
 * (`phrasesOf` of «Ролик из материалов»), so this works with and without a transcript. The same `snapToPhrases` as the
 * materials montage moves an edge that falls inside a phrase to that phrase's edge.
 */

const r2 = (value: number) => Math.round(value * 100) / 100;
export const MIN_REMIX_PIECE_SEC = 1;
/** Tolerance of the guard: an edge closer than this to a phrase edge counts as on the edge. */
const EDGE_TOL = 0.03;

/** Edges (start or end of a segment) that fall strictly inside a phrase: must be empty for every rendered variant. */
export function cutsInsidePhrases(segments: readonly RemixSegment[], phrases: readonly RemixSegment[]): Array<{ at: number; phrase: RemixSegment }> {
  const out: Array<{ at: number; phrase: RemixSegment }> = [];
  for (const s of segments) for (const at of [s.start, s.end]) {
    const phrase = phrases.find(p => at > p.start + EDGE_TOL && at < p.end - EDGE_TOL);
    if (phrase) out.push({ at, phrase });
  }
  return out;
}

/** Pauses between phrases that are long enough to cut in (the planner's `silences`). */
export function gapsBetween(phrases: readonly RemixSegment[], duration: number, min = 0.35): RemixSegment[] {
  const out: RemixSegment[] = [];
  let cursor = 0;
  for (const p of phrases) {
    if (p.start - cursor >= min) out.push({ start: r2(cursor), end: r2(p.start) });
    cursor = Math.max(cursor, p.end);
  }
  if (duration - cursor >= min) out.push({ start: r2(cursor), end: r2(duration) });
  return out;
}

/**
 * Segments (in play order) → the same segments on whole phrases. Snapping can make two segments overlap in the source
 * (B: the end of the setup and the start of the payoff in one phrase); the earlier one then ends where the later one starts,
 * which is a phrase start minus padding, i.e. a pause. A segment shorter than `MIN_REMIX_PIECE_SEC` after that is dropped.
 */
export function wholePhraseSegments(segments: readonly RemixSegment[], phrases: readonly RemixSegment[], duration: number): RemixSegment[] {
  if (!phrases.length) return segments.map(s => ({ ...s }));
  // Only an edge inside a phrase or right on its edge moves (to the phrase edge plus a breath); an edge already on a pause stays,
  // so this is idempotent.
  const inside = (at: number) => phrases.some(p => at > p.start - EDGE_TOL && at < p.end + EDGE_TOL);
  const snapped = segments.map(s => {
    const out = snapToPhrases({ clip: 0, start: s.start, end: s.end }, phrases, duration);
    return { start: inside(s.start) ? r2(out.start) : s.start, end: inside(s.end) ? r2(out.end) : s.end };
  });
  const bySource = snapped.map((s, i) => ({ s, i })).sort((x, y) => x.s.start - y.s.start);
  for (let k = 0; k + 1 < bySource.length; k++) {
    const a = bySource[k].s, b = bySource[k + 1].s;
    if (a.end > b.start) {
      if (b.end <= a.end && b.start >= a.start) { b.end = b.start; continue; } // b swallowed by a: drop b
      a.end = b.start;
    }
  }
  return snapped.filter(s => s.end - s.start >= MIN_REMIX_PIECE_SEC);
}

/**
 * Brings the total length under `max` seconds by ending the LAST segment earlier, always on a phrase end (+ padding, never
 * into the next phrase); drops trailing segments when no phrase end fits. Never cuts a phrase.
 */
export function fitWholePhrases(segments: readonly RemixSegment[], phrases: readonly RemixSegment[], max: number): RemixSegment[] {
  const out = segments.map(s => ({ ...s }));
  const total = () => out.reduce((n, s) => n + (s.end - s.start), 0);
  while (out.length && total() > max) {
    const last = out[out.length - 1];
    const budget = max - (total() - (last.end - last.start));
    if (!phrases.length) { if (budget >= MIN_REMIX_PIECE_SEC) last.end = r2(last.start + budget); else out.pop(); continue; }
    const ends = phrases.filter(p => p.end > last.start && p.end <= last.start + budget).map(p => {
      const next = phrases.find(q => q.start >= p.end);
      return r2(Math.min(next ? next.start : p.end + 0.15, p.end + 0.15, last.start + budget));
    }).filter(e => e - last.start >= MIN_REMIX_PIECE_SEC && !phrases.some(p => e > p.start + EDGE_TOL && e < p.end - EDGE_TOL));
    if (ends.length) last.end = Math.max(...ends);
    else out.pop();
  }
  return out;
}
