/**
 * B-roll as editable layers (owner 07.12, project fa017447: «подсъёмы дёргаются, их нельзя двигать, менять длину, удалять»).
 * «Ролик из материалов» used to burn the b-roll into the draft MP4 (ffmpeg overlay), so the editor saw one picture and nothing to grab.
 * Now every b-roll piece is a short clip of its own (a pool material of the business, with HANDLE_SEC of spare picture on each side)
 * and an insert of the project document («Свой материал» lane): moved, trimmed, extended within its clip, deleted, faded — and the
 * preview and the export draw it like any insert. Pure (browser and server).
 */
import type { MontageInsert } from "./doc";

export const BROLL = {
  /** shortest b-roll on screen: under ~1.8 s a cut-away reads as a flash (the jerk the owner saw) */
  minLen: 1.8,
  maxLen: 5,
  /** base picture between two b-rolls: shorter than this flashes for a moment — the two are joined instead */
  minGap: 1.5,
  /** a b-roll edge moves at most this far to sit on a word boundary (the picture changes between words, not inside one) */
  snap: 0.4,
  /** spare picture rendered before and after each b-roll clip, so it can be extended or slipped in the editor */
  handle: 2,
  /** soft cross-fade at both ends of a b-roll, seconds */
  fade: 0.2,
  /** nothing starts in the opening (the hook) or runs into the last moment */
  notBefore: 1.5,
  tail: 0.3,
} as const;

export type BrollPiece = { clip: number; start: number; end: number; at: number; why?: string };
type W = { start: number; end: number };

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * Smooth b-roll on the output timeline: edges on word boundaries (within `snap`), every piece 1.8–5 s, no flash of the base picture
 * shorter than `minGap` between two pieces (the later one starts where the earlier ends), nothing in the hook or the last 0.3 s, never
 * over a face range. A piece that overlaps the one before moves on in time keeping its length (the earlier gives way down to 1.8 s when
 * the end is near), it is not shortened into a drop. `clipDur[clip]` bounds the source range. Pure.
 */
export function smoothBroll(pieces: readonly BrollPiece[], words: readonly W[], outSec: number, clipDur: readonly number[],
  /** where the speaker must stay visible (keepFace, output seconds): stretching never runs back over them (controller 07.12) */
  faces: readonly { start: number; end: number }[] = [],
  /** every piece left out, with the reason (the build journal: no b-roll vanishes without a word, owner 10.12) */
  onDrop?: (p: BrollPiece, why: string) => void): BrollPiece[] {
  const starts = words.map((w) => w.start), ends = words.map((w) => w.end);
  const near = (t: number, pts: number[]) => { let best = t, bd: number = BROLL.snap; for (const p of pts) { const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } } return best; };
  const out: BrollPiece[] = [];
  for (const raw of [...pieces].sort((a, b) => a.at - b.at)) {
    const d = clipDur[raw.clip];
    if (d === undefined) { onDrop?.(raw, "unknown clip"); continue; }
    let at = Math.max(BROLL.notBefore, near(raw.at, starts));
    let len = Math.min(BROLL.maxLen, raw.end - raw.start);
    len = near(at + len, ends) - at;
    if (len < BROLL.minLen - 1e-6) len = BROLL.minLen;
    const prev = out.at(-1);
    let joined = false;
    if (prev) {
      const prevEnd = prev.at + (prev.end - prev.start);
      // an overlap: this one MOVES ON (keeps its length) to where the earlier ends — it is not cut short or dropped (owner 10.12)
      if (at < prevEnd) { at = prevEnd; joined = true; }
      else if (at - prevEnd < BROLL.minGap) {
        // a short flash of the base between two b-rolls: stretch the earlier one to meet this one if its clip has the picture
        const room = (clipDur[prev.clip] ?? prev.end) - prev.end;
        if (room >= at - prevEnd) prev.end = r3(prev.end + (at - prevEnd));
        else { at = prevEnd; joined = true; }
      }
    }
    let end = Math.min(at + len, outSec - BROLL.tail);
    if (prev && joined && end - at < BROLL.minLen - 1e-6) {
      // no room before the end: the earlier one gives way (down to the shortest b-roll), this one starts that much sooner
      const give = Math.min(BROLL.minLen - (end - at), (prev.end - prev.start) - BROLL.minLen);
      if (give > 1e-6) { prev.end = r3(prev.end - give); at -= give; end = Math.min(at + len, outSec - BROLL.tail); }
    }
    len = Math.min(BROLL.maxLen, end - at);
    const start = Math.max(0, Math.min(raw.start, d - len));
    if (len < BROLL.minLen - 1e-6 || start + len > d + 1e-6) { onDrop?.(raw, len < BROLL.minLen - 1e-6 ? `only ${Math.max(0, len).toFixed(1)} s left on screen (after the one before / the end)` : "past the end of its clip"); continue; }
    out.push({ clip: raw.clip, start: r3(start), end: r3(start + len), at: r3(at), ...(raw.why ? { why: raw.why } : {}) });
  }
  // last: off the faces (the protected hook / CTA / interview / edges of a talk). One that starts on a face MOVES ON to its end when it
  // still fits (≥ 1.8 s before the next face, the end and the next insert, inside its clip); one running into a face ends 0.1 s before
  // it; under 1.8 s it goes (owner 10.12: «left out: starts on the speaker's face» for 2 of 3 inserts — they are moved now)
  const fs = [...faces].sort((a, b) => a.start - b.start);
  const kept: BrollPiece[] = [];
  for (const [i, b] of out.entries()) {
    const len0 = b.end - b.start;
    let at = b.at;
    for (const f of fs) if (f.start <= at + 1e-6 && f.end > at + 1e-6) at = r3(f.end + 0.05);
    const prev = kept.at(-1);
    if (prev && at < prev.at + (prev.end - prev.start) - 1e-6) at = r3(prev.at + (prev.end - prev.start));
    for (const f of fs) if (f.start <= at + 1e-6 && f.end > at + 1e-6) at = r3(f.end + 0.05);
    let end = Math.min(at + len0, outSec - BROLL.tail);
    const next = out[i + 1];
    if (at > b.at + 1e-6 && next) end = Math.min(end, next.at - 0.05);
    for (const f of fs) if (f.start > at + 1e-6 && f.start < end) end = Math.min(end, f.start - 0.1);
    const len = end - at;
    const d = clipDur[b.clip] ?? b.end;
    const start = Math.max(0, Math.min(b.start, d - len));
    if (len < BROLL.minLen - 1e-6) {
      onDrop?.(b, at > b.at + 1e-6 ? "starts on the speaker's protected face (keepFace) and has no room after it" : "too short before the speaker's protected face (keepFace)");
      continue;
    }
    kept.push({ ...b, at: r3(at), start: r3(start), end: r3(start + len) });
  }
  return kept;
}

/** The source range of the clip rendered for a b-roll piece: the piece plus `handle` on each side, inside the source. */
export function clipWindow(piece: Pick<BrollPiece, "start" | "end">, sourceDur: number, handle: number = BROLL.handle): { start: number; end: number; from: number } {
  const start = r3(Math.max(0, piece.start - handle)), end = r3(Math.min(sourceDur, piece.end + handle));
  return { start, end, from: r3(piece.start - start) };
}

/**
 * Inserts after the cuts changed (the person cut words or a range; the plan's cuts): an insert never runs across a cut — its picture
 * would jump forward by the cut. It keeps its longest uncut stretch (a video's in-point moves with a trimmed head); one left
 * shorter than 1 s, or fully inside a cut, is removed. Pure.
 */
export function fitInsertsToCuts<T extends MontageInsert>(inserts: readonly T[] | undefined, cuts: readonly { start: number; end: number }[] | undefined): T[] | undefined {
  if (!inserts) return inserts;
  const cs = [...(cuts ?? [])].sort((a, b) => a.start - b.start);
  const out: T[] = [];
  for (const x of inserts) {
    let pieces: Array<{ start: number; end: number }> = [{ start: x.start, end: x.end }];
    for (const c of cs) pieces = pieces.flatMap((p) => (c.end <= p.start || c.start >= p.end ? [p] : [
      ...(c.start > p.start ? [{ start: p.start, end: c.start }] : []), ...(c.end < p.end ? [{ start: c.end, end: p.end }] : []),
    ]));
    const best = pieces.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    if (!best || best.end - best.start < 1 - 1e-6) continue;
    if (best.start === x.start && best.end === x.end) { out.push(x); continue; }
    out.push({ ...x, start: r3(best.start), end: r3(best.end), ...(x.kind === "video" ? { from: r3((x.from ?? 0) + best.start - x.start) } : {}) });
  }
  return out;
}

/**
 * A new range for an insert from a drag, kept inside its clip: the head cannot go before the clip's first frame (in-point ≥ 0), the
 * length cannot outrun the clip (no frozen last frame). Photos and inserts without a known clip length are free. Pure.
 */
export function clampInsertRange(x: Pick<MontageInsert, "kind" | "start" | "end" | "from" | "srcDur">, start: number, end: number): { start: number; end: number; from?: number } {
  if (x.kind !== "video") return { start, end };
  const from0 = x.from ?? 0;
  const moveOnly = Math.abs((end - start) - (x.end - x.start)) < 1e-6;
  if (moveOnly) return { start, end, from: from0 };
  const trimLeft = Math.abs(end - x.end) < 1e-6 && Math.abs(start - x.start) > 1e-6;
  let from = from0;
  if (trimLeft) {
    start = Math.max(start, x.start - from0); // the in-point cannot go below 0
    from = r3(from0 + start - x.start);
  }
  if (x.srcDur !== undefined) {
    const room = x.srcDur - from;
    if (end - start > room) { if (trimLeft) start = r3(end - room); else end = r3(start + room); }
  }
  return { start: r3(start), end: r3(end), from };
}

/** How opaque an insert is at source second `t` (fade in and out over `BROLL.fade` when the insert has `fade`). */
export function insertAlpha(x: Pick<MontageInsert, "start" | "end" | "fade">, t: number): number {
  if (!x.fade) return 1;
  const f = Math.min(BROLL.fade, (x.end - x.start) / 3);
  return Math.max(0, Math.min(1, (t - x.start) / f, (x.end - t) / f));
}
