/**
 * The «Видео» row of the timeline (owner 13.12: «хочу на таймлайне видеть основные видео»): the kept pieces of the main clip in output
 * order, and the edits made right on them — trim a piece edge by frames, split at the playhead, cut a marked range. Everything is a
 * change of `doc.cuts` (source seconds), so captions, own material and plaques follow by the same time map as for any other cut.
 * Frame accurate: times snap to the frame grid (30 fps, the export rate), never to caption words. Pure.
 */
import { buildTimeMap, type TimeMap } from "@/lib/montage/time-map";
import type { MontageDoc } from "./doc";

export const VIDEO_FPS = 30;
export const FRAME_SEC = 1 / VIDEO_FPS;
/** The montage never becomes shorter than this by a cut on the video row (seconds). */
export const MIN_OUTPUT_SEC = 1;

type Cut = NonNullable<MontageDoc["cuts"]>[number];
type Doc = Pick<MontageDoc, "duration" | "cuts"> & { videoSplits?: number[] };

const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** A source second on the frame grid (and inside the clip). */
export const snapFrame = (t: number, duration: number) => Math.max(0, Math.min(duration, r3(Math.round(t * VIDEO_FPS) / VIDEO_FPS)));

export type VideoPiece = { sourceStart: number; sourceEnd: number; outputStart: number; outputEnd: number };

/** The kept pieces in output order, divided further at the split points the person set. */
export function videoPieces(doc: Doc, map?: TimeMap): VideoPiece[] {
  const m = map ?? buildTimeMap(doc.duration, doc.cuts ?? []);
  const splits = [...(doc.videoSplits ?? [])].sort((x, y) => x - y);
  return m.kept.flatMap((s) => {
    const inner = splits.filter((x) => x > s.sourceStart + FRAME_SEC / 2 && x < s.sourceEnd - FRAME_SEC / 2);
    const edges = [s.sourceStart, ...inner, s.sourceEnd];
    return edges.slice(1).map((e, i) => ({ sourceStart: edges[i], sourceEnd: e, outputStart: s.outputStart + edges[i] - s.sourceStart, outputEnd: s.outputStart + e - s.sourceStart }));
  });
}

let seq = 0;
const cutId = () => `cut-v-${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Sorted, merged cuts (touching ones joined; a changed cut loses its word links). */
function normalise(cuts: Cut[]): Cut[] {
  const out: Cut[] = [];
  for (const c of [...cuts].sort((x, y) => x.start - y.start)) {
    const last = out.at(-1);
    if (last && c.start <= last.end + 1e-4) { if (c.end > last.end) { last.end = c.end; last.wordIds = undefined; } }
    else out.push({ ...c });
  }
  return out.filter((c) => c.end - c.start > 1e-4);
}
const kept = (duration: number, cuts: readonly Cut[]) => duration - cuts.reduce((n, c) => n + (c.end - c.start), 0);

/**
 * Cuts the source range [a, b] out, frame accurate (no word snapping): parts already cut stay cut. Null when less than a frame would go
 * or the montage would become shorter than `MIN_OUTPUT_SEC`.
 */
export function cutFrames(doc: Doc, a: number, b: number): Cut[] | null {
  const lo = snapFrame(Math.min(a, b), doc.duration), hi = snapFrame(Math.max(a, b), doc.duration);
  if (hi - lo < FRAME_SEC / 2) return null;
  const before = normalise(doc.cuts ?? []);
  const next = normalise([...before, { start: lo, end: hi, id: cutId(), origin: "manual", reason: "Вырезано на шкале" }]);
  if (kept(doc.duration, next) < MIN_OUTPUT_SEC - 1e-6) return null;
  if (Math.abs(kept(doc.duration, next) - kept(doc.duration, before)) < 1e-4) return null;
  return next;
}

/** Brings the source range [a, b] back (the frames there are kept again); a cut that only partly overlaps keeps its other part. */
export function uncutFrames(doc: Doc, a: number, b: number): Cut[] {
  const lo = snapFrame(Math.min(a, b), doc.duration), hi = snapFrame(Math.max(a, b), doc.duration);
  const out: Cut[] = [];
  for (const c of doc.cuts ?? []) {
    if (c.end <= lo || c.start >= hi) { out.push(c); continue; }
    if (c.start < lo) out.push({ ...c, end: lo, wordIds: undefined });
    if (c.end > hi) out.push({ ...c, start: hi, id: c.start < lo ? cutId() : c.id, wordIds: undefined });
  }
  return out.filter((c) => c.end - c.start > 1e-4).sort((x, y) => x.start - y.start);
}

/**
 * How far a piece edge may go (source seconds): inward up to one frame before the other edge, outward over the cut that touches it
 * (the frames cut there come back) — never across another kept piece.
 */
export function trimBounds(doc: Doc, piece: Pick<VideoPiece, "sourceStart" | "sourceEnd">, edge: "l" | "r"): { min: number; max: number } {
  const cuts = normalise(doc.cuts ?? []);
  if (edge === "l") {
    const touching = cuts.find((c) => Math.abs(c.end - piece.sourceStart) < 1e-3);
    return { min: touching ? touching.start : piece.sourceStart, max: piece.sourceEnd - FRAME_SEC };
  }
  const touching = cuts.find((c) => Math.abs(c.start - piece.sourceEnd) < 1e-3);
  return { min: piece.sourceStart + FRAME_SEC, max: touching ? touching.end : piece.sourceEnd };
}

/** A piece edge moved to source second `to` (clamped to `trimBounds`, on the frame grid): the new cuts, or null when nothing changes. */
export function trimPiece(doc: Doc, piece: Pick<VideoPiece, "sourceStart" | "sourceEnd">, edge: "l" | "r", to: number): Cut[] | null {
  const { min, max } = trimBounds(doc, piece, edge);
  const at = snapFrame(Math.max(min, Math.min(max, to)), doc.duration);
  const from = edge === "l" ? piece.sourceStart : piece.sourceEnd;
  if (Math.abs(at - from) < FRAME_SEC / 2) return null;
  // left edge to the right / right edge to the left: those frames go; the other way they come back
  const removes = edge === "l" ? at > from : at < from;
  return removes ? cutFrames(doc, from, at) : uncutFrames(doc, at, from);
}

/** «Разрезать здесь»: a split point at source second `t` inside a kept piece (not at its edges). Null when there is nothing to split. */
export function splitVideoAt<T extends Doc>(doc: T, t: number): T | null {
  const at = snapFrame(t, doc.duration);
  const piece = videoPieces(doc).find((p) => at > p.sourceStart + FRAME_SEC / 2 && at < p.sourceEnd - FRAME_SEC / 2);
  if (!piece) return null;
  const splits = [...(doc.videoSplits ?? []), at].sort((x, y) => x - y).slice(-300);
  return { ...doc, videoSplits: splits };
}

/** A selection on the video row: a source range as the timeline key «start:end». */
export const videoKey = (a: number, b: number) => `${r3(Math.min(a, b))}:${r3(Math.max(a, b))}`;
export function parseVideoKey(key: string): { start: number; end: number } | null {
  const m = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/u.exec(key);
  if (!m) return null;
  const start = Number(m[1]), end = Number(m[2]);
  return end > start ? { start, end } : null;
}

/** An output-time range marked on the row → the source range it covers (from the first kept frame to the last). */
export function outputRangeToSource(map: TimeMap, a: number, b: number): { start: number; end: number } | null {
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(map.outputDuration, Math.max(a, b));
  if (hi - lo <= 1e-6) return null;
  const segA = map.kept.find((s) => lo >= s.outputStart - 1e-9 && lo < s.outputEnd);
  const segB = [...map.kept].reverse().find((s) => hi > s.outputStart && hi <= s.outputEnd + 1e-9);
  if (!segA || !segB) return null;
  return { start: segA.sourceStart + lo - segA.outputStart, end: segB.sourceStart + hi - segB.outputStart };
}
