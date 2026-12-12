/**
 * Rules of the server build («Новый ролик» → «Смонтировать») that do not need ffmpeg or the database (owner 10.12, «мне нужны наконец-то
 * хорошие готовые видео»):
 *  - «не резать»: an already edited video keeps its whole timeline — the build and the editor's automatic montage only add graphics,
 *    captions and music (`wantsKeepWhole`, `KEEP_WHOLE_NOTE`, `withoutCuts`);
 *  - quiet speech: a voice at −30…−45 dB passed no VAD gate and was never given to whisper — the captions were silently empty
 *    (`normalizeSpeech`, `speechOutcome`);
 *  - b-roll that never reached the reel (main + 5 b-roll → zero inserts): pieces the director put among the main cut become inserts
 *    (`strayBroll`), and when b-roll clips were given but no insert came out, the build places them itself (`autoBroll`).
 * Pure: the tests drive every rule here.
 */
import type { ClaudeMontagePlan } from "@/lib/montage/claude/plan";

// ------------------------------------------------------------------ «не резать»

/**
 * The request says the video is already edited / only graphics and captions are wanted (RU, LV, EN). Never true for a request that only
 * mentions cutting in another sense («нарезка из 3 видео» is a request TO cut).
 */
export function wantsKeepWhole(text: string | null | undefined): boolean {
  const t = (text ?? "").toLowerCase().replace(/ё/gu, "е").replace(/\s+/gu, " ");
  if (!t.trim()) return false;
  return [
    // RU
    /не\s*(резать|режь|режьте|нарезай|нарезать|обрезай|обрезать|сокращай|сокращать|трогай(те)?\s*(монтаж|видео|склейки))/u,
    /без\s*(нарезки|резки|обрезки|склеек|сокращени)/u,
    /уже\s*(смонтирован|змонтирован|готов|нарезан|отмонтирован)/u,
    /(готовое|готовый|смонтированное|смонтированный)\s*(видео|ролик)/u,
    /(только|просто|лишь)\s*(графику|графика|титры|субтитры|плашки)/u,
    /(видео|ролик)\s*(целиком|полностью)/u,
    // LV
    /negriez|nesagriez|negriezt|nesagriezt|bez\s*(griešanas|griezumiem|montāžas)/u,
    /jau\s*(samontēt|nomontēt|gatav)/u,
    /(tikai|vienkārši)\s*(grafik|titr|subtitr|plāksn)/u,
    // EN
    /(don'?t|do not|no)\s*(cut|cuts|trim|edit the cut)/u,
    /already\s*(edited|cut|done)/u,
    /(only|just)\s*(graphics|captions|subtitles|titles|overlays)/u,
    /keep\s*(the\s*)?(whole|full|entire)\s*(video|clip)/u,
  ].some((r) => r.test(t));
}

/** The constraint for the editor's automatic montage (and its revisions) on a «не резать» project. */
export const KEEP_WHOLE_NOTE = "ВИДЕО УЖЕ СМОНТИРОВАНО (выбор клиента «не резать»): оставь видео целиком — cuts пустой массив, никаких склеек, не вырезай паузы, тишину и повторы, не меняй длину. Добавляй только графику (плашки, при желании зумы), титры и музыку.\n\n";

/** A plan for a «не резать» project: whatever the model returned, no cut reaches the timeline. */
export function withoutCuts<P extends Pick<ClaudeMontagePlan, "cuts">>(plan: P): P {
  return plan.cuts.length ? { ...plan, cuts: [] } : plan;
}

// ------------------------------------------------------------------ quiet speech

const RATE = 16_000;
const FRAME = 0.02;

/** Loudness of a clip: the 95th percentile of 20 ms frame levels (≈ the level of its speech) and the sample peak, dBFS. */
export function speechLevel(pcm: Float32Array, rate = RATE): { p95Db: number; peakDb: number } {
  const size = Math.max(1, Math.round(rate * FRAME));
  const n = Math.floor(pcm.length / size);
  if (!n) return { p95Db: -120, peakDb: -120 };
  const dbs = new Float64Array(n);
  let peak = 0;
  for (let f = 0; f < n; f++) {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) { const v = pcm[i]; sum += v * v; const a = Math.abs(v); if (a > peak) peak = a; }
    dbs[f] = 10 * Math.log10(sum / size + 1e-12);
  }
  dbs.sort();
  return { p95Db: +dbs[Math.min(n - 1, Math.floor(0.95 * (n - 1)))].toFixed(1), peakDb: +(20 * Math.log10(peak + 1e-12)).toFixed(1) };
}

/** Below this the clip is digital silence / hiss: nothing to recognise. */
export const SILENT_DB = -62;
/** The level quiet speech is brought up to (−20 dBFS of the loud frames: what the VAD gates and whisper expect from a normal voice). */
const TARGET_DB = -20;

/**
 * Quiet speech brought to a normal level before the VAD and whisper (a voice recorded at −30…−45 dB: the VAD's absolute gate 0.008 ≈ −42 dB
 * dropped it, so whisper was never run and the captions were empty with no word said). Gain up to +30 dB, never past −1 dBFS of the peak;
 * a clip already loud enough, or silence, is returned as is. Pure (a new array when gained).
 */
export function normalizeSpeech(pcm: Float32Array, rate = RATE): { pcm: Float32Array; gainDb: number; level: { p95Db: number; peakDb: number } } {
  const level = speechLevel(pcm, rate);
  if (level.p95Db <= SILENT_DB || level.p95Db >= TARGET_DB - 4) return { pcm, gainDb: 0, level };
  const gainDb = Math.min(30, TARGET_DB - level.p95Db, -1 - level.peakDb);
  if (gainDb < 3) return { pcm, gainDb: 0, level };
  const g = 10 ** (gainDb / 20);
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] * g;
  return { pcm: out, gainDb: +gainDb.toFixed(1), level };
}

export type SpeechStatus = "ok" | "no_speech" | "failed";

/**
 * What the build says about the captions (never a silent empty result): words → ok; no words and nothing voice-like in the sound (no audio
 * track, silence, the VAD found no speech even after the gain) → «no_speech»; no words though the sound has voice → «failed». Pure.
 */
export function speechOutcome(i: { words: number; hasAudio: boolean; voiced: boolean }): SpeechStatus {
  if (i.words > 0) return "ok";
  return i.hasAudio && i.voiced ? "failed" : "no_speech";
}

// ------------------------------------------------------------------ b-roll

export type BrollPick = { clip: number; start: number; end: number; at: number; why?: string };
export type Seg = { clip: number; start: number; end: number };

/**
 * Pieces of b-roll clips the director put into `segments` (the cut is only the talking clips'; was: the main clip's: they used to be dropped without a trace)
 * → b-roll at the place they had on the director's timeline. Pure.
 */
export function strayBroll(segments: readonly Seg[], main: number | ReadonlySet<number>): BrollPick[] {
  const out: BrollPick[] = [];
  let at = 0;
  // owner 13.12: several clips may talk — a piece of any of them stays in the cut
  const talks = (c: number) => (typeof main === "number" ? c === main : main.has(c));
  for (const s of segments) {
    const len = s.end - s.start;
    if (!(len > 0)) continue;
    if (!talks(s.clip)) out.push({ clip: s.clip, start: s.start, end: s.start + Math.min(len, 5), at: +at.toFixed(3), why: "кусок подсъёма из выбора режиссёра" });
    else at += len;
  }
  return out;
}

/** Motion between neighbouring stills of a clip (mean absolute difference of small grey frames, 0..255) at the time between them. */
export type MotionPoint = { t: number; score: number };

/**
 * B-roll placed by rule when b-roll clips were given and no insert came out of the director (owner 10.12: main + 5 b-roll, the reel had
 * none): the speech between the hook (`hook` s) and the call to action (last `tail` s) is covered every `cadence` s by a `len` s piece,
 * the clips taken in turn, each piece from the liveliest part of its clip not used yet (`motion`; the clip's middle when unknown),
 * never over a face range. Pure.
 */
export function autoBroll(o: {
  outSec: number; clips: ReadonlyArray<{ clip: number; duration: number; motion?: readonly MotionPoint[] }>;
  faces?: readonly { start: number; end: number }[]; hook?: number; tail?: number; cadence?: number; len?: number;
}): BrollPick[] {
  const hook = o.hook ?? 2, tail = o.tail ?? 2.5, cadence = o.cadence ?? 4, want = o.len ?? 2.4;
  const usable = o.clips.filter((c) => c.duration >= 1.6);
  if (!usable.length) return [];
  const out: BrollPick[] = [];
  const used = new Map<number, Array<{ start: number; end: number }>>();
  const faces = o.faces ?? [];
  let k = 0;
  for (let at = hook + 0.5; at + 1.5 <= o.outSec - tail; at += cadence) {
    let len = Math.min(want, o.outSec - tail - at);
    // never over a face range: start after it, or end before it
    const f = faces.find((x) => x.start < at + len && x.end > at);
    if (f) { if (f.start - at >= 1.5) len = f.start - 0.1 - at; else continue; }
    if (len < 1.5) continue;
    const c = usable[k++ % usable.length];
    const taken = used.get(c.clip) ?? [];
    const free = (s: number) => s >= 0 && s + len <= c.duration && !taken.some((u) => s < u.end && s + len > u.start);
    const ranked = [...(c.motion ?? [])].filter((m) => m.t > 0.3 && m.t < c.duration - 0.3).sort((a, b) => b.score - a.score).map((m) => m.t - len / 2);
    const candidates = [...ranked, c.duration / 2 - len / 2, 0.3, c.duration - len - 0.3, 0].map((s) => Math.max(0, Math.min(c.duration - len, s)));
    const start = candidates.find(free);
    if (start === undefined) continue;
    taken.push({ start, end: start + len });
    used.set(c.clip, taken);
    out.push({ clip: c.clip, start: +start.toFixed(3), end: +(start + len).toFixed(3), at: +at.toFixed(3), why: "подсъём по правилу (режиссёр не поставил)" });
  }
  return out;
}

/** A free source range of `len` s in a clip: its liveliest part not used yet, else its middle / start / end. Pure. */
function freeRange(c: { duration: number; motion?: readonly MotionPoint[] }, len: number, taken: ReadonlyArray<{ start: number; end: number }>): number | undefined {
  if (c.duration < len) return undefined;
  const free = (s: number) => s >= 0 && s + len <= c.duration + 1e-6 && !taken.some((u) => s < u.end && s + len > u.start);
  const ranked = [...(c.motion ?? [])].filter((m) => m.t > 0.3 && m.t < c.duration - 0.3).sort((a, b) => b.score - a.score).map((m) => m.t - len / 2);
  const edges = taken.flatMap((u) => [u.end + 0.2, u.start - 0.2 - len]);
  return [...ranked, c.duration / 2 - len / 2, 0.3, c.duration - len - 0.3, 0, ...edges].map((x) => +Math.max(0, Math.min(c.duration - len, x)).toFixed(3)).find(free);
}

/**
 * `count` inserts spread evenly over [from, to]: equal length (≤ `len`, ≥ `minLen`), equal gaps ≥ `minGap`. The existing b-roll pieces keep
 * their order and take all slots but one; the free slot is the one that moves them least. null: it does not fit, a face range is in the
 * way, or a piece that is not b-roll is among them. Pure.
 */
function respace(pieces: readonly BrollPick[], isB: (p: BrollPick) => boolean, faces: readonly { start: number; end: number }[],
  o0: { from: number; to: number; len: number; minLen: number; minGap: number; count: number }): { moved: Array<[BrollPick, number, number]>; slot: number; at: number; len: number } | null {
  if (pieces.some((p) => !isB(p)) || o0.count < 1) return null;
  // protected faces at the edges (the hook, the CTA) only narrow the stretch; one left inside it splits it — no even spread then
  let from = o0.from, to = o0.to;
  for (const f of [...faces].sort((a, b) => a.start - b.start)) if (f.start <= from + 1e-6 && f.end > from) from = f.end + 0.05;
  for (const f of [...faces].sort((a, b) => b.end - a.end)) if (f.end >= to - 1e-6 && f.start < to) to = f.start - 0.1;
  if (faces.some((f) => f.end > from + 1e-6 && f.start < to - 1e-6)) return null;
  const o = { ...o0, from, to };
  const span = o.to - o.from;
  if (span <= 0) return null;
  // rounded DOWN to ms: the gaps never come out a hair under `minGap`
  const len = Math.floor(Math.min(o.len, (span - (o.count - 1) * o.minGap) / o.count) * 1000) / 1000;
  if (len < o.minLen - 1e-6) return null;
  const gap = o.count > 1 ? (span - o.count * len) / (o.count - 1) : 0;
  const slots = Array.from({ length: o.count }, (_, i) => Math.ceil((o.from + i * (len + gap)) * 1000 - 1e-6) / 1000);
  const old = [...pieces].sort((a, b) => a.at - b.at);
  let best = -1, cost = Infinity;
  for (let free = 0; free < o.count; free++) {
    const c = old.reduce((n, p, i) => n + Math.abs(slots[i < free ? i : i + 1] - p.at), 0);
    if (c < cost) { cost = c; best = free; }
  }
  // a piece keeps its own length when shorter (its clip may have no more picture), never below the shortest b-roll
  const moved = old.map((p, i): [BrollPick, number, number] => [p, slots[i < best ? i : i + 1], Math.floor(Math.max(o.minLen, Math.min(p.end - p.start, len)) * 1000) / 1000]);
  return { moved, slot: best, at: slots[best], len };
}

/**
 * B-roll variety and density (owner 10.12, main + 5 b-roll → 2 inserts, both from one clip, one lost without a word): after the director and
 * the cleaning,
 *  - two inserts in a row never come from the same b-roll clip when another one was given (the later one takes the least used other clip,
 *    its liveliest free part, same length) — the clips go round-robin;
 *  - the speech after the hook (`hook` s) up to the last `tail` s gets about one insert per `every` s (13 s reel → 3; at least 2 when two
 *    or more b-roll clips were given and they fit): missing ones go at the start of the largest free stretch (`minGap` s of the main
 *    picture between inserts), never over a face range, from the least used clip that is not the neighbour's.
 * Inserts from clips that are not b-roll (the main clip's own other moments) are kept as they are. `notes`: every change, for the journal. Pure.
 */
export function balanceBroll(o: {
  pieces: readonly BrollPick[]; outSec: number; clips: ReadonlyArray<{ clip: number; duration: number; motion?: readonly MotionPoint[] }>;
  faces?: readonly { start: number; end: number }[]; hook?: number; tail?: number; len?: number; every?: number; minGap?: number; max?: number;
}): { pieces: BrollPick[]; notes: string[]; want: number } {
  // the smoothing after this moves an edge up to 0.4 s onto a word and joins inserts closer than 1.5 s: the gaps here leave room for it
  const hook = o.hook ?? 2, tail = o.tail ?? 0.5, want0 = o.len ?? 2.4, every = o.every ?? 4, minGap = o.minGap ?? 2, snap = 0.4;
  const notes: string[] = [];
  const clips = o.clips.filter((c) => c.duration >= 1.6);
  const ids = clips.map((c) => c.clip);
  const byId = new Map(clips.map((c) => [c.clip, c]));
  const pieces = [...o.pieces].sort((a, b) => a.at - b.at).map((p) => ({ ...p }));
  if (!ids.length) return { pieces, notes, want: 0 };
  const isB = (p: BrollPick) => byId.has(p.clip);
  const usedCount = (id: number) => pieces.filter((p) => p.clip === id).length;
  const takenOf = (id: number, except?: BrollPick) => pieces.filter((p) => p.clip === id && p !== except).map((p) => ({ start: p.start, end: p.end }));
  /** the least used b-roll clip that is none of `avoid`; when none of the others has room, any (one b-roll video: its other parts) */
  const pick = (avoid: Array<number | undefined>, len: number, except?: BrollPick, strictOnly = false) => {
    const order = [...ids].sort((a, b) => usedCount(a) - usedCount(b) || ids.indexOf(a) - ids.indexOf(b));
    for (const strict of strictOnly ? [true] : [true, false]) {
      for (const id of order) {
        if (strict && avoid.includes(id)) continue;
        const start = freeRange(byId.get(id)!, len, takenOf(id, except));
        if (start !== undefined) return { clip: id, start };
      }
    }
    return null;
  };
  const tag = (p: BrollPick) => `c${p.clip + 1}@${p.at.toFixed(1)}`;

  // 1. round-robin: never the same b-roll clip twice in a row when another was given
  if (ids.length >= 2) {
    for (let i = 1; i < pieces.length; i++) {
      const p = pieces[i], prev = pieces[i - 1];
      if (!isB(p) || p.clip !== prev.clip) continue;
      const len = p.end - p.start;
      const alt = pick([prev.clip, pieces[i + 1]?.clip], len, p, true);
      if (!alt) continue;
      notes.push(`${tag(p)}: same clip as the insert before → c${alt.clip + 1} ${alt.start.toFixed(1)}–${(alt.start + len).toFixed(1)} s`);
      Object.assign(p, { clip: alt.clip, start: alt.start, end: +(alt.start + len).toFixed(3), why: `${p.why ? `${p.why}; ` : ""}другой подсъём (не два одинаковых подряд)` });
    }
  }

  // 2. density: about one insert per `every` s of speech after the hook
  const span = o.outSec - hook - snap - tail;
  // inserts may be a little shorter (≥ 1.8 s, the shortest b-roll that does not flash) so that «about one per `every` s» fits (13 s: 3 × 2.1 s)
  const minLen = 1.8;
  const faces = o.faces ?? [];
  // the count is «one per `every` s after the hook»; what fits is measured on the time open for b-roll (protected faces — the CTA, an
  // interview — are main picture, they also count as the gap between two inserts)
  const lo = hook + snap, hi = o.outSec - tail;
  const openStretches = faces.reduce<Array<{ start: number; end: number }>>((gs, f) => gs.flatMap((g) => (f.end <= g.start || f.start >= g.end ? [g]
    : [...(f.start > g.start ? [{ start: g.start, end: f.start }] : []), ...(f.end < g.end ? [{ start: f.end, end: g.end }] : [])])), span > 0 ? [{ start: lo, end: hi }] : []);
  const fits = openStretches.reduce((n, g) => n + Math.max(0, Math.floor((g.end - g.start + minGap) / (minLen + minGap))), 0);
  const want = Math.min(o.max ?? 10, fits, Math.max(Math.round(span / every), Math.min(2, ids.length)));
  const open = openStretches.reduce((n, g) => n + g.end - g.start, 0);
  const len0 = want > 0 ? Math.max(minLen, Math.min(want0, (open - (want - openStretches.length) * minGap) / want)) : want0;
  while (pieces.filter(isB).length < want) {
    // free stretches of [hook, outSec − tail]: away from every insert by `minGap`, off the faces
    const busy = [...pieces.map((p) => ({ start: p.at - minGap, end: p.at + (p.end - p.start) + minGap })), ...faces].sort((a, b) => a.start - b.start);
    let gaps: Array<{ start: number; end: number }> = [{ start: hook + snap, end: o.outSec - tail }];
    for (const b of busy) gaps = gaps.flatMap((g) => (b.end <= g.start || b.start >= g.end ? [g] : [...(b.start > g.start ? [{ start: g.start, end: b.start }] : []), ...(b.end < g.end ? [{ start: b.end, end: g.end }] : [])]));
    const g = gaps.filter((x) => x.end - x.start >= minLen - 1e-6).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
    if (!g) {
      // no stretch is free because the inserts sit badly (live 10.12: «density: 2 of 3 — no free stretch left» on a 14 s reel): they are
      // spread evenly over the speech after the hook instead — each moves in time, longer ones give way down to 1.8 s — and the missing
      // one takes the slot that moves the others least. Not over faces, not with inserts of the main clip (those stay where they are).
      const re = respace(pieces, isB, faces, { from: hook + snap, to: o.outSec - tail, len: len0, minLen, minGap, count: pieces.filter(isB).length + 1 });
      if (!re) { notes.push(`density: ${pieces.filter(isB).length} of ${want} — no free stretch left`); break; }
      for (const [p, at, len] of re.moved) {
        if (Math.abs(p.at - at) > 0.05 || Math.abs((p.end - p.start) - len) > 0.05) notes.push(`${tag(p)} moved to ${at.toFixed(1)} s, ${len.toFixed(1)} s long (room for one more)`);
        p.at = at; p.end = +(p.start + len).toFixed(3);
      }
      const before = re.slot > 0 ? re.moved[re.slot - 1]?.[0] : undefined, after = re.moved[re.slot]?.[0];
      const alt = pick([before?.clip, after?.clip], re.len);
      if (!alt) { notes.push(`density: no free part of the b-roll clips for ${re.len.toFixed(1)} s`); break; }
      const np: BrollPick = { clip: alt.clip, start: alt.start, end: +(alt.start + re.len).toFixed(3), at: re.at, why: "подсъём для плотности (≈ раз в 3–5 с речи)" };
      pieces.push(np);
      pieces.sort((a, b) => a.at - b.at);
      notes.push(`added ${tag(np)} ${np.start.toFixed(1)}–${np.end.toFixed(1)} s (density: want ${want} for ${o.outSec.toFixed(1)} s)`);
      continue;
    }
    const len = +Math.min(len0, g.end - g.start).toFixed(3);
    // at the start of the stretch: the next one still fits after it (centred, two short leftovers fit nothing)
    const at = +g.start.toFixed(3);
    const before = [...pieces].reverse().find((p) => p.at < at), after = pieces.find((p) => p.at > at);
    const alt = pick([before?.clip, after?.clip], len);
    if (!alt) { notes.push(`density: no free part of the b-roll clips for ${len.toFixed(1)} s`); break; }
    const np: BrollPick = { clip: alt.clip, start: alt.start, end: +(alt.start + len).toFixed(3), at, why: "подсъём для плотности (≈ раз в 3–5 с речи)" };
    pieces.push(np);
    pieces.sort((a, b) => a.at - b.at);
    notes.push(`added ${tag(np)} ${np.start.toFixed(1)}–${np.end.toFixed(1)} s (density: want ${want} for ${o.outSec.toFixed(1)} s)`);
  }
  return { pieces, notes, want };
}

/** Motion of a clip from its grey stills (equal size, any order by time). Pure. */
export function motionOf(stills: ReadonlyArray<{ t: number; grey: Uint8Array }>): MotionPoint[] {
  const s = [...stills].sort((a, b) => a.t - b.t);
  const out: MotionPoint[] = [];
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1].grey, b = s[i].grey;
    const n = Math.min(a.length, b.length);
    if (!n) continue;
    let sum = 0;
    for (let j = 0; j < n; j++) sum += Math.abs(a[j] - b[j]);
    out.push({ t: +((s[i - 1].t + s[i].t) / 2).toFixed(2), score: +(sum / n).toFixed(2) });
  }
  return out;
}

// ------------------------------------------------------------------ build log

/** The build's journal: kept with the project (the doc's `buildLog`) so the next failure is explainable. */
export function buildLogger(max = 80, width = 300) {
  const lines: string[] = [];
  const t0 = Date.now();
  return {
    lines,
    add(line: string) {
      const l = `${((Date.now() - t0) / 1000).toFixed(1)} s · ${line}`.replace(/\s+/gu, " ").slice(0, width);
      if (lines.length < max) lines.push(l);
      else lines[max - 1] = l;
    },
  };
}

// ------------------------------------------------------------------ b-roll placement (one step, the single source of truth)

/** B-roll placement on the output timeline (owner 10.12, project 6752e6a0: open 2.0–4.3 and 8.4–12.4, yet 1 insert came out). */
export const PLACE = {
  /** an insert is at least this long (shorter reads as a flash) … */
  minLen: 1.5,
  /** … and about this long (a longer one in a long window: the window is split into several) */
  maxLen: 2.5,
  /** one insert per this many seconds after the hook */
  every: 4,
  hook: 2,
  /** nothing runs into the last moment */
  tail: 0.3,
  max: 10,
} as const;

/** The open windows of the output timeline: [hook, outSec − tail] minus the protected faces; only those ≥ `minLen`. Pure. */
export function openWindows(outSec: number, faces: readonly { start: number; end: number }[], o: { hook?: number; tail?: number; minLen?: number } = {}): Array<{ start: number; end: number }> {
  const hook = o.hook ?? PLACE.hook, tail = o.tail ?? PLACE.tail, minLen = o.minLen ?? PLACE.minLen;
  let ws: Array<{ start: number; end: number }> = outSec - tail > hook ? [{ start: hook, end: outSec - tail }] : [];
  for (const f of faces) ws = ws.flatMap((g) => (f.end <= g.start || f.start >= g.end ? [g] : [...(f.start > g.start ? [{ start: g.start, end: f.start }] : []), ...(f.end < g.end ? [{ start: f.end, end: g.end }] : [])]));
  return ws.filter((g) => g.end - g.start >= minLen - 1e-6).map((g) => ({ start: +g.start.toFixed(3), end: +g.end.toFixed(3) })).sort((a, b) => a.start - b.start);
}

/**
 * ONE placement step for b-roll (replaces clean → off-faces → smooth → balance → smooth, where every pass could drop what the one before
 * had fitted). The open windows (`openWindows`) get slots: a window takes ⌊length / minLen⌋ at most, the count is the director's inserts
 * (+ stray ones) and, with `fill`, about one per `every` s after the hook (≥ 2 when two b-roll clips were given), shared over the windows
 * by length; a window is cut into equal parts, each slot at the start of its part, `minLen`…`maxLen` long (a little longer rather than
 * leave a flash of the face). Every candidate takes the nearest free slot — slid left or right and shortened to fit, its source start
 * kept where the clip allows; it is left out only when every slot is taken. Free slots (fill) take the least used b-roll clip, its
 * liveliest unused part. Never the same clip twice in a row when another clip can give the picture. `notes`: every decision. Pure.
 */
export function placeBroll(o: {
  pieces: readonly BrollPick[]; outSec: number; faces: readonly { start: number; end: number }[];
  /** clips the slots may take (b-roll videos, with their motion); with `fill` the free slots are filled from them */
  clips: ReadonlyArray<{ clip: number; duration: number; motion?: readonly MotionPoint[] }>;
  /** duration of every clip of the build (bounds a candidate's source range) */
  clipDur: readonly number[]; fill?: boolean; hook?: number; every?: number; minLen?: number; maxLen?: number;
  /** every candidate left out, with the reason (the journal) */
  onDrop?: (p: BrollPick, why: string) => void;
}): { pieces: BrollPick[]; notes: string[]; want: number; windows: Array<{ start: number; end: number }> } {
  const minLen = o.minLen ?? PLACE.minLen, maxLen = o.maxLen ?? PLACE.maxLen, hook = o.hook ?? PLACE.hook, every = o.every ?? PLACE.every;
  const notes: string[] = [];
  const windows = openWindows(o.outSec, o.faces, { hook, minLen });
  const tag = (p: { clip: number; at: number }) => `c${p.clip + 1}@${p.at.toFixed(1)}`;
  const cands = [...o.pieces].filter((p) => {
    const ok = Number.isInteger(p.clip) && o.clipDur[p.clip] !== undefined && o.clipDur[p.clip] >= minLen - 1e-6;
    if (!ok) { const why = o.clipDur[p.clip] === undefined ? "unknown clip" : "its clip is shorter than the shortest insert"; notes.push(`${tag(p)} left out: ${why}`); o.onDrop?.(p, why); }
    return ok;
  }).sort((a, b) => a.at - b.at);
  const usable = o.clips.filter((c) => c.duration >= minLen - 1e-6);
  const ids = usable.map((c) => c.clip);
  const caps = windows.map((w) => Math.floor((w.end - w.start + 1e-6) / minLen));
  const capTotal = caps.reduce((n, c) => n + c, 0);
  const span = Math.max(0, o.outSec - hook);
  const density = o.fill && ids.length ? Math.max(Math.round(span / every), Math.min(2, ids.length)) : 0;
  const want = Math.min(PLACE.max, capTotal, Math.max(cands.length, density));
  notes.push(`open windows: ${windows.map((w) => `${w.start.toFixed(1)}–${w.end.toFixed(1)}`).join(", ") || "none"} (${windows.reduce((n, w) => n + w.end - w.start, 0).toFixed(1)} s, room for ${capTotal}); want ${want} (director/stray ${cands.length}${o.fill ? `, ≈1 per ${every} s → ${density}` : ""})`);
  // the slots: first every candidate's own window (the nearest one; on a tie the later — the picture right after the words), then the
  // rest shared over the windows by length (the longest part first)
  const k = windows.map(() => 0);
  const dist = (t: number, w: { start: number; end: number }) => (t < w.start ? w.start - t : t > w.end ? t - w.end : 0);
  for (const c of cands) {
    let best = -1;
    windows.forEach((w, i) => { if (k[i] < caps[i] && (best < 0 || dist(c.at, w) <= dist(c.at, windows[best]) + 1e-6)) best = i; });
    if (best >= 0 && k.reduce((n, x) => n + x, 0) < want) k[best]++;
  }
  for (let n = k.reduce((m, x) => m + x, 0); n < want; n++) {
    let best = -1, bestLen = -1;
    windows.forEach((w, i) => { if (k[i] < caps[i]) { const part = (w.end - w.start) / (k[i] + 1); if (part > bestLen) { bestLen = part; best = i; } } });
    if (best < 0) break;
    k[best]++;
  }
  type Slot = { at: number; len: number; p?: BrollPick };
  const slots: Slot[] = windows.flatMap((w, i) => {
    if (!k[i]) return [];
    const part = (w.end - w.start) / k[i];
    // a little longer than maxLen rather than a flash (< 0.6 s) of the face before the next slot
    const len = part <= maxLen + 0.6 ? part - (k[i] > 1 ? 0.05 : 0) : maxLen;
    return Array.from({ length: k[i] }, (_, j) => ({ at: +(w.start + j * part).toFixed(3), len: +Math.max(minLen, Math.min(len, w.end - (w.start + j * part))).toFixed(3) }));
  });
  // every candidate to a slot, in the director's order (never swapped), the least total sliding (a small dynamic programme)
  const nC = cands.length, nS = slots.length, SKIP = 1e6;
  const cost: number[][] = Array.from({ length: nC + 1 }, () => Array(nS + 1).fill(Infinity));
  for (let j = 0; j <= nS; j++) cost[0][j] = 0;
  for (let i = 1; i <= nC; i++) {
    cost[i][0] = cost[i - 1][0] + SKIP;
    for (let j = 1; j <= nS; j++) cost[i][j] = Math.min(cost[i][j - 1], cost[i - 1][j] + SKIP, cost[i - 1][j - 1] + Math.abs(cands[i - 1].at - slots[j - 1].at));
  }
  const match: Array<[number, number]> = [];
  for (let i = nC, j = nS; i > 0;) {
    if (j > 0 && cost[i][j] === cost[i][j - 1]) j--;
    else if (j > 0 && cost[i][j] === cost[i - 1][j - 1] + Math.abs(cands[i - 1].at - slots[j - 1].at)) { match.push([i - 1, j - 1]); i--; j--; }
    else i--;
  }
  const takenC = new Set<number>();
  for (const [ci, si] of match.reverse()) {
    const c = cands[ci], s = slots[si];
    const dur = o.clipDur[c.clip];
    const len = Math.min(s.len, dur);
    if (len < minLen - 1e-6) continue;
    const start = Math.max(0, Math.min(c.start, dur - len));
    s.p = { clip: c.clip, start: +start.toFixed(3), end: +(start + len).toFixed(3), at: s.at, ...(c.why ? { why: c.why } : {}) };
    takenC.add(ci);
    if (Math.abs(c.at - s.at) > 0.05 || Math.abs((c.end - c.start) - len) > 0.05) notes.push(`${tag(c)} placed at ${s.at.toFixed(1)}–${(s.at + len).toFixed(1)} s (${len.toFixed(1)} s, open window)`);
  }
  cands.forEach((c, ci) => { if (!takenC.has(ci)) { const why = `every open window is full (${slots.length} slot(s))`; notes.push(`${tag(c)} left out: ${why}`); o.onDrop?.(c, why); } });
  // variety and the free slots: the least used clip that is not a neighbour's, its liveliest free part
  const placed = () => slots.filter((s) => s.p).map((s) => s.p!);
  const usedCount = (id: number) => placed().filter((p) => p.clip === id).length;
  const takenOf = (id: number, except?: BrollPick) => placed().filter((p) => p.clip === id && p !== except).map((p) => ({ start: p.start, end: p.end }));
  const byId = new Map(usable.map((c) => [c.clip, c]));
  const pick = (avoid: Array<number | undefined>, len: number, except?: BrollPick, strictOnly = false) => {
    const order = [...ids].sort((a, b) => usedCount(a) - usedCount(b) || ids.indexOf(a) - ids.indexOf(b));
    for (const strict of strictOnly ? [true] : [true, false]) for (const id of order) {
      if (strict && avoid.includes(id)) continue;
      const start = freeRange(byId.get(id)!, len, takenOf(id, except));
      if (start !== undefined) return { clip: id, start };
    }
    return null;
  };
  slots.forEach((s, i) => {
    const prev = slots[i - 1]?.p, next = slots[i + 1]?.p;
    if (!s.p) {
      if (!o.fill || !ids.length) return;
      // the slot's length, else shorter (down to minLen): a short b-roll video still gives a second, different part
      let alt: { clip: number; start: number } | null = null, len = s.len;
      for (const l of [s.len, 2, minLen].filter((x) => x <= s.len + 1e-6)) { alt = pick([prev?.clip, next?.clip], l); len = l; if (alt) break; }
      if (!alt) { notes.push(`slot ${s.at.toFixed(1)} s: no free part of the b-roll clips for ${minLen.toFixed(1)} s`); return; }
      s.p = { clip: alt.clip, start: alt.start, end: +(alt.start + len).toFixed(3), at: s.at, why: "подсъём для плотности (≈ раз в 4 с речи)" };
      notes.push(`added ${tag(s.p)} ${s.p.start.toFixed(1)}–${s.p.end.toFixed(1)} s (density: want ${want} for ${o.outSec.toFixed(1)} s)`);
      return;
    }
    const p = s.p;
    const clash = takenOf(p.clip, p).some((u) => p.start < u.end && p.end > u.start);
    if ((prev && prev.clip === p.clip) || clash) {
      const len = p.end - p.start;
      const alt = pick([prev?.clip, next?.clip], len, p, !clash);
      if (alt) {
        notes.push(`${tag(p)}: ${clash ? "same picture as another insert" : "same clip as the insert before"} → c${alt.clip + 1} ${alt.start.toFixed(1)}–${(alt.start + len).toFixed(1)} s`);
        Object.assign(p, { clip: alt.clip, start: alt.start, end: +(alt.start + len).toFixed(3), why: `${p.why ? `${p.why}; ` : ""}другой подсъём (не два одинаковых подряд)` });
      }
    }
  });
  return { pieces: placed().sort((a, b) => a.at - b.at), notes, want, windows };
}
