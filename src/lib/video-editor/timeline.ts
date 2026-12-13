/**
 * The editor's timeline as data (ported from Social Assist `montage-timeline.tsx`, adapted to the panel's document):
 * items on lanes in OUTPUT time (after the cuts), the inverse to source time for a drag, and the edits a drag or a key makes.
 * Pure: the component (`content/video/[id]/timeline.tsx`) only draws and routes the pointer.
 */
import type { MontageProject } from "@/lib/montage/types";
import { buildTimeMap, projectInterval, type KeptSegment } from "@/lib/montage/time-map";
import { visibleCards } from "@/lib/montage/compose";
import { wholeWords } from "@/lib/montage/claude/plan";
import type { MontageDoc, MontageInsert } from "./doc";
import { clampInsertRange } from "./broll";
import { cutFrames, parseVideoKey } from "./video-row";

/** `video`: a piece or a marked range of the main clip on the «Видео» row (key: source range «start:end», video-row.ts) */
export type TlKind = "anim" | "overlay" | "insert" | "card" | "zoom" | "quiet" | "dip" | "video";
export type TlRef = { kind: TlKind; key: string };
/** 0 plaques · 1 own material · 2 captions · 3 zooms and caption pauses · 4 music lowered by hand */
export type TlLane = 0 | 1 | 2 | 3 | 4;
export type TlItem = { ref: TlRef; lane: TlLane; start: number; end: number; label: string; segment: KeptSegment; fragment: number; locked: boolean; /** SA MG8: a punch (jump) zoom, drawn differently and removable with one tap */ punch?: boolean };

/** Shortest item a drag may leave, seconds. */
export const TL_MIN_LEN = 0.3;

type Dip = { start: number; end: number; level: number };
type Doc = MontageProject & { inserts?: MontageInsert[]; musicDips?: Dip[] };

/** Every item of the project on its lane, in output seconds. An item split by a cut shows as locked pieces (move it in the source). */
export function itemsOf(p: Doc): TlItem[] {
  const map = buildTimeMap(p.duration, p.cuts ?? []);
  const src: Array<Omit<TlItem, "segment" | "fragment">> = [];
  for (const a of p.anims ?? []) src.push({ ref: { kind: "anim", key: a.name }, lane: 0, start: a.start, end: a.end, label: a.label, locked: false });
  for (const o of p.overlays) src.push({ ref: { kind: "overlay", key: o.id }, lane: 0, start: o.start, end: o.end, label: o.text.replace(/\n/g, " "), locked: false });
  for (const x of p.inserts ?? []) src.push({ ref: { kind: "insert", key: x.id }, lane: 1, start: x.start, end: x.end, label: x.name, locked: false });
  const visible = visibleCards(p);
  for (const c of visible) {
    const original = p.cards.find((x) => x.id === c.id);
    if (!original) continue;
    const split = visible.filter((x) => x.id === c.id).length > 1;
    const crossesCut = (p.cuts ?? []).some((cut) => original.start < cut.end && original.end > cut.start);
    src.push({ ref: { kind: "card", key: c.id }, lane: 2, start: c.start, end: c.end, label: p.words.slice(c.from, c.to + 1).map((w) => w.text).join(" "), locked: split || crossesCut });
  }
  p.zooms.forEach((z, i) => src.push({ ref: { kind: "zoom", key: String(i) }, lane: 3, start: z.start, end: z.end, label: `×${z.scale.toFixed(2)}`, locked: false, ...(z.snap === true ? { punch: true } : {}) }));
  p.captionOff.forEach((r, i) => src.push({ ref: { kind: "quiet", key: String(i) }, lane: 3, start: r.start, end: r.end, label: "—", locked: false }));
  (p.musicDips ?? []).forEach((d, i) => src.push({ ref: { kind: "dip", key: String(i) }, lane: 4, start: d.start, end: d.end, label: `${Math.round(d.level * 100)}%`, locked: false }));
  let n = 0;
  return src.flatMap((item) => {
    const idx = n++;
    // a stale range may poke past the source end: clip it instead of failing the whole editor
    const start = Math.max(0, item.start), end = Math.min(p.duration, item.end);
    const pieces = end > start ? projectInterval(map, start, end) : [];
    return pieces.map((piece, k) => {
      const segment = map.kept.find((s) => piece.start >= s.outputStart - 1e-6 && piece.end <= s.outputEnd + 1e-6) ?? map.kept[0];
      return { ...item, start: piece.start, end: piece.end, segment, fragment: idx * 100 + k, locked: item.locked || pieces.length > 1 };
    });
  });
}

/** An output-time range of a fragment → its exact source range (the fragment lives inside one kept segment). */
export function sourceRangeForOutput(item: Pick<TlItem, "segment" | "locked">, start: number, end: number): { start: number; end: number } {
  if (item.locked || end <= start || start < item.segment.outputStart - 1e-6 || end > item.segment.outputEnd + 1e-6) throw new Error("INVALID_TIMELINE_FRAGMENT_RANGE");
  return { start: item.segment.sourceStart + start - item.segment.outputStart, end: item.segment.sourceStart + end - item.segment.outputStart };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** New source range of one item. A video insert trimmed on the left keeps its picture in place (its in-point moves with it). */
export function setRange<T extends Doc>(p: T, ref: TlRef, start: number, end: number): T {
  start = r3(start); end = r3(end);
  switch (ref.kind) {
    case "anim": return { ...p, anims: (p.anims ?? []).map((a) => (a.name === ref.key ? { ...a, start, end } : a)) };
    case "overlay": return { ...p, overlays: p.overlays.map((o) => (o.id === ref.key ? { ...o, start, end } : o)) };
    case "insert": return { ...p, inserts: (p.inserts ?? []).map((x) => {
      if (x.id !== ref.key) return x;
      // a video insert trimmed on the left keeps its picture in place (its in-point moves); it never runs past its own clip
      const c = clampInsertRange(x, start, end);
      return { ...x, start: c.start, end: c.end, ...(x.kind === "video" && c.from !== undefined ? { from: c.from } : {}) };
    }) };
    case "card": return { ...p, cards: p.cards.map((c) => (c.id === ref.key ? { ...c, start, end } : c)) };
    case "zoom": return { ...p, zooms: p.zooms.map((z, i) => (String(i) === ref.key ? { ...z, start, end } : z)) };
    case "quiet": return { ...p, captionOff: p.captionOff.map((r, i) => (String(i) === ref.key ? { start, end } : r)) };
    case "dip": return { ...p, musicDips: (p.musicDips ?? []).map((d, i) => (String(i) === ref.key ? { ...d, start, end } : d)) };
    case "video": return p; // the video row trims by its own edges (video-row.ts)
  }
}

/** Removes a plaque, an insert, a zoom or a caption pause, or cuts the marked video frames (captions are removed in «Текст и вырезы», not here). */
export function removeItem<T extends Doc>(p: T, ref: TlRef): T {
  switch (ref.kind) {
    case "anim": return { ...p, anims: (p.anims ?? []).filter((a) => a.name !== ref.key) };
    case "overlay": return { ...p, overlays: p.overlays.filter((o) => o.id !== ref.key) };
    case "insert": return { ...p, inserts: (p.inserts ?? []).filter((x) => x.id !== ref.key) };
    case "zoom": return { ...p, zooms: p.zooms.filter((_, i) => String(i) !== ref.key) };
    case "quiet": return { ...p, captionOff: p.captionOff.filter((_, i) => String(i) !== ref.key) };
    case "dip": return { ...p, musicDips: (p.musicDips ?? []).filter((_, i) => String(i) !== ref.key) };
    case "card": return p;
    case "video": {
      // the marked frames are cut out (frame accurate, not by words); nothing happens when the whole clip would go
      const r = parseVideoKey(ref.key);
      const cuts = r ? cutFrames(p, r.start, r.end) : null;
      return cuts ? { ...p, cuts } : p;
    }
  }
}

/**
 * Drag maths in output seconds: move / left edge / right edge inside the item's segment, snapped to `points` within `snapSec`.
 * Returns the new range and the snap point hit (for the guide line).
 */
export function dragRange(d: { mode: "move" | "l" | "r"; start: number; end: number; min: number; max: number }, dt: number, points: readonly number[], snapSec: number): { start: number; end: number; hit: number | null } {
  const snap = (t: number) => {
    let best = t, bd = snapSec, hit: number | null = null;
    for (const x of points) { const dd = Math.abs(x - t); if (dd < bd) { bd = dd; best = x; hit = x; } }
    return { t: best, hit };
  };
  const { min, max } = d;
  if (d.mode === "move") {
    const len = d.end - d.start;
    let ns = Math.max(min, Math.min(max - len, d.start + dt));
    const a = snap(ns), b = snap(ns + len);
    let hit: number | null = null;
    if (a.hit !== null && (b.hit === null || Math.abs(a.t - ns) <= Math.abs(b.t - (ns + len)))) { ns = a.t; hit = a.hit; }
    else if (b.hit !== null) { ns = b.t - len; hit = b.hit; }
    const s = Math.max(min, Math.min(max - len, ns));
    return { start: s, end: s + len, hit };
  }
  if (d.mode === "l") {
    const r = snap(Math.max(min, Math.min(d.end - TL_MIN_LEN, d.start + dt)));
    return { start: Math.max(min, Math.min(d.end - TL_MIN_LEN, r.t)), end: d.end, hit: r.hit };
  }
  const r = snap(Math.min(max, Math.max(d.start + TL_MIN_LEN, d.end + dt)));
  return { start: d.start, end: Math.max(d.start + TL_MIN_LEN, Math.min(max, r.t)), hit: r.hit };
}

let cutSeq = 0;
/**
 * «Вырезать» a source range marked on the timeline: never half a word, merged with touching cuts. Null when nothing is left to cut
 * (shorter than 0.05 s) or the whole video would go.
 */
export function cutRange(d: Pick<MontageDoc, "duration" | "cuts" | "words">, a: number, b: number): MontageDoc["cuts"] | null {
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(d.duration, Math.max(a, b));
  const c = wholeWords({ start: lo, end: hi }, d.words);
  if (c.end - c.start < 0.05) return null;
  const all = [...(d.cuts ?? []), { start: r3(c.start), end: r3(c.end), id: `cut-tl-${Date.now().toString(36)}${(cutSeq++).toString(36)}`, origin: "manual" as const, reason: "Вырезано на шкале" }]
    .sort((x, y) => x.start - y.start);
  const merged: NonNullable<MontageDoc["cuts"]> = [];
  for (const x of all) {
    const last = merged.at(-1);
    if (last && x.start <= last.end + 0.01) { last.end = Math.max(last.end, x.end); last.wordIds = undefined; }
    else merged.push({ ...x });
  }
  const left = d.duration - merged.reduce((n, x) => n + (x.end - x.start), 0);
  if (left < 1) return null;
  return merged;
}

/** Inserts on screen at a source second (the last added wins when two overlap). */
export function insertAt(inserts: readonly MontageInsert[] | undefined, t: number): MontageInsert | null {
  const on = (inserts ?? []).filter((x) => t >= x.start && t < x.end);
  return on.at(-1) ?? null;
}

/** Hand-lowered music stretches in output time (for the mix and the preview). */
export function dipOutputSpans(p: Pick<Doc, "duration" | "cuts" | "musicDips">): Array<Dip> {
  const map = buildTimeMap(p.duration, p.cuts ?? []);
  return (p.musicDips ?? []).filter((d) => d.end > d.start).flatMap((d) => projectInterval(map, Math.max(0, d.start), Math.min(p.duration, d.end)).map((x) => ({ ...x, level: d.level })));
}

/** A new range at the playhead, `len` seconds long, inside the source. */
export function rangeAt(t: number, duration: number, len: number): { start: number; end: number } {
  const start = r3(Math.max(0, Math.min(t, duration - Math.min(len, duration))));
  return { start, end: r3(Math.min(duration, start + len)) };
}

/** Output spans where the source sound is off (inserts «в разрез»), for the audio mix. */
export function mutedOutputSpans(p: Pick<Doc, "duration" | "cuts" | "inserts">): Array<{ start: number; end: number }> {
  const map = buildTimeMap(p.duration, p.cuts ?? []);
  return (p.inserts ?? []).filter((x) => x.mute && x.end > x.start).flatMap((x) => projectInterval(map, Math.max(0, x.start), Math.min(p.duration, x.end)));
}
