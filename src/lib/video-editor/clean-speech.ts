/**
 * Правила владельца для речи в роликах (06.12.2026): речь без пауз (динамика) и без мата — мат запикивается или вырезается,
 * в титрах закрыт звёздочками. Чистые функции: время, отрезки, слова; ffmpeg-фильтр пика собирается здесь же.
 */

export type Seg = { clip: number; start: number; end: number; why?: string };
export type Span = { start: number; end: number };

/** Roots of swear words (ru, lv, en) — a word containing one is bleeped and masked in captions. */
const PROFANITY = [
  // ru
  "хуй", "хуе", "хуё", "хуя", "хуи", "пизд", "ебат", "ебан", "ебал", "ебло", "ёб", "еби", "ебу", "ебё", "заеб", "заёб", "уеб", "уёб", "выеб", "наеб", "наёб", "проеб", "отъеб",
  "бля", "блят", "сука", "суки", "сучк", "мудак", "мудил", "гандон", "пидор", "пидар", "залуп", "дроч", "шлюх",
  "нахер", "нахрен", "похер", "охер", "херов", "хера", "херн", "ёпт", "епт", "ёпэ", "мудо", "долбо", "уебок", "ебуч", "ебич",
  // lv
  "pimp", "pizd", "dirst", "maukas", "mauka", "pidar", "huj", "hui", "bļa", "blja", "nahuj",
  // en
  "fuck", "shit", "bitch", "cunt", "dick", "asshole", "bastard", "motherf",
];
/** Short roots match only at the start of the word (so «судак», «дирижёр» stay clean). */
const PREFIX_ONLY = new Set(["dirst", "dick", "ёб", "еби", "ебу", "ебё", "huj", "hui", "pimp", "хера", "херн", "херов", "мудо", "долбо", "епт", "ёпт", "ёпэ"]);
/** Whole words only (their roots are parts of clean words: «sūdzība», «sudrabs»). */
const EXACT = new Set(["sūds", "sūdi", "sūdu", "sūdā", "suds", "sudi", "dirsa", "dirsu", "dirsā", "kuce", "kuces"]);

export function isProfane(word: string): boolean {
  // the recogniser itself sometimes writes a swear word censored («б***», «f**k»): a word with stars inside is a swear word
  if (/\p{L}\*+/u.test(word)) return true;
  const w = word.toLowerCase().replace(/[^\p{L}]/gu, "");
  if (w.length < 3) return false;
  if (EXACT.has(w)) return true;
  return PROFANITY.some((r) => (PREFIX_ONLY.has(r) ? w.startsWith(r) : w.includes(r)));
}

/** «блять» → «б***» — the first letter stays so the caption still reads as a word. */
export function maskProfanity(text: string): string {
  return text.replace(/[\p{L}]+/gu, (w) => (isProfane(w) ? w[0] + "*".repeat(Math.max(2, w.length - 1)) : w));
}

/**
 * Speech without pauses: every piece with speech is split into its voiced parts, gaps over `maxGap` are cut out
 * (each part keeps `pad` of air). Pieces without speech (b-roll, atmosphere) stay as they are.
 */
export function tightenPauses(segs: readonly Seg[], spansOf: (clip: number) => readonly Span[], maxGap = 0.3, pad = 0.08): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    const voiced = spansOf(s.clip).filter((v) => v.end > s.start && v.start < s.end).map((v) => ({ start: Math.max(s.start, v.start - pad), end: Math.min(s.end, v.end + pad) }));
    if (!voiced.length) { out.push({ ...s }); continue; }
    const merged: Span[] = [];
    for (const v of voiced) {
      const last = merged[merged.length - 1];
      if (last && v.start - last.end <= maxGap) last.end = Math.max(last.end, v.end);
      else merged.push({ ...v });
    }
    // the piece starts/ends on its own edges when speech is right there (no clipped first/last syllable)
    if (merged[0].start - s.start <= maxGap) merged[0].start = s.start;
    const tail = merged[merged.length - 1];
    if (s.end - tail.end <= maxGap) tail.end = s.end;
    for (const m of merged) if (m.end - m.start >= 0.25) out.push({ clip: s.clip, start: +m.start.toFixed(3), end: +m.end.toFixed(3), why: s.why });
  }
  return out;
}

/** Where a moment of the old output timeline lands after `tightenPauses` (a moment inside a removed pause → the next kept moment). */
export function remapTime(t: number, before: readonly Seg[], after: readonly Seg[]): number {
  let off = 0;
  for (const s of before) {
    const len = s.end - s.start;
    if (t <= off + len + 1e-6) {
      const src = s.start + Math.max(0, t - off);
      let o2 = 0;
      for (const a of after) {
        if (a.clip === s.clip && src <= a.end + 1e-6 && a.end > s.start && a.start < s.end) return +(o2 + Math.max(0, src - a.start)).toFixed(3);
        o2 += a.end - a.start;
      }
      return +o2.toFixed(3);
    }
    off += len;
  }
  return +after.reduce((n, a) => n + a.end - a.start, 0).toFixed(3);
}

/** ffmpeg filter_complex for bleeping: the voice is muted over each range and a 1 kHz tone plays there instead. */
export function bleepFilter(ranges: readonly Span[], duration: number): string | null {
  const r = ranges.filter((x) => x.end > x.start).map((x) => ({ start: Math.max(0, x.start - 0.03), end: Math.min(duration, x.end + 0.03) }));
  if (!r.length) return null;
  const on = r.map((x) => `between(t,${x.start.toFixed(3)},${x.end.toFixed(3)})`).join("+");
  return `[0:a]volume=0:enable='${on}'[m];sine=f=1000:sample_rate=48000:d=${duration.toFixed(3)},aformat=channel_layouts=stereo,volume=0.25,volume=0:enable='not(${on})'[b];[m][b]amix=inputs=2:duration=first:normalize=0[a]`;
}

export type TimedWord = { start: number; end: number; text: string; raw?: string };

/** A word the montage must not keep: a swear word by the dictionary or flagged by the AI (raw starts with "**"). */
export function isBadWord(w: TimedWord): boolean {
  return (w.raw ?? "").startsWith("**") || isProfane(w.raw ?? w.text);
}

/**
 * Speech without pauses, by the recognised words (not by loudness, which split noisy shots into 0.3 s shreds) — the montage
 * norms of Social Assist (MONTAGE MEMORY §4) in code:
 *  - a piece with speech is cut only where the gap between two words is longer than `maxGap` (owner-rules.ts: 0.6 s), never inside a word;
 *  - swear words are cut out whole (and nothing grows back into them);
 *  - every kept part keeps `pad` of air (80–120 ms: a breath that leads into the word stays);
 *  - no kept part is shorter than `minPiece` (owner: «без рваных обрывков»): a short part first takes air from the silence around it,
 *    then joins its neighbour across a pause; a part walled in by swear words and still too short is dropped;
 *  - parts never overlap. Pieces without words stay as they are.
 */
export function tightenByWords(segs: readonly Seg[], wordsOf: (clip: number) => readonly TimedWord[], maxGap = 0.6, pad = 0.12, minPiece = 0.8): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    // a word belongs to the piece when its middle is inside (a word cut in half by the piece edge is not a word of it)
    const inside = wordsOf(s.clip).filter((w) => (w.start + w.end) / 2 > s.start && (w.start + w.end) / 2 < s.end).sort((a, b) => a.start - b.start);
    if (!inside.length) { out.push({ ...s }); continue; }
    type Run = { start: number; end: number; lo: number; hi: number };
    const runs: Run[] = [];
    let cur: { start: number; end: number } | null = null;
    const close = () => { if (cur) runs.push({ ...cur, lo: s.start, hi: s.end }); cur = null; };
    for (const w of inside) {
      if (isBadWord(w)) { close(); continue; }
      if (cur && w.start - cur.end <= maxGap) cur.end = Math.max(cur.end, w.end);
      else { close(); cur = { start: w.start, end: w.end }; }
    }
    close();
    if (!runs.length) continue;
    const bad = inside.filter(isBadWord);
    // the room each run may use: up to the swear word next to it, the piece edge, or half of the pause to the next run
    runs.forEach((r, i) => {
      const prevBad = bad.filter((b) => b.end <= r.start + 1e-6).pop();
      const nextBad = bad.find((b) => b.start >= r.end - 1e-6);
      const prev = runs[i - 1], next = runs[i + 1];
      r.lo = Math.max(s.start, prevBad ? prevBad.end + 0.02 : -Infinity, prev ? (prev.end + r.start) / 2 : -Infinity);
      r.hi = Math.min(s.end, nextBad ? nextBad.start - 0.02 : Infinity, next ? (r.end + next.start) / 2 : Infinity);
    });
    const parts = runs.map((r, i) => {
      const prevBad = bad.some((b) => b.end <= r.start + 1e-6 && (i === 0 || b.start >= runs[i - 1].end));
      const nextBad = bad.some((b) => b.start >= r.end - 1e-6 && (i === runs.length - 1 || b.end <= runs[i + 1].start));
      let start = Math.max(r.lo, r.start - pad), end = Math.min(r.hi, r.end + pad);
      // the piece starts/ends on its own edges when speech is right there (no clipped first/last syllable)
      if (i === 0 && !prevBad && r.start - s.start <= maxGap) start = s.start;
      if (i === runs.length - 1 && !nextBad && s.end - r.end <= maxGap) end = s.end;
      return { start, end, lo: r.lo, hi: r.hi };
    });
    // short parts: first more air from the silence around them, then join a neighbour across a pause (never across a swear word)
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.end - p.start >= minPiece) continue;
      const grow = (minPiece - (p.end - p.start)) / 2;
      p.start = Math.max(p.lo, p.start - grow); p.end = Math.min(p.hi, p.end + grow);
      if (p.end - p.start < minPiece) { const more = minPiece - (p.end - p.start); p.start = Math.max(p.lo, p.start - more); p.end = Math.min(p.hi, p.end + more); }
    }
    const joined: typeof parts = [];
    for (const p of parts) {
      const last = joined.at(-1);
      const swearBetween = last ? bad.some((b) => b.start >= last.end - 1e-6 && b.end <= p.start + 1e-6) : true;
      if (last && !swearBetween && (last.end - last.start < minPiece - 1e-6 || p.end - p.start < minPiece - 1e-6)) { last.end = p.end; last.hi = p.hi; continue; }
      joined.push({ ...p });
    }
    for (const p of joined) {
      if (p.end - p.start < minPiece - 1e-6) continue; // walled in by swear words and still a shred: dropped
      const prev = out.at(-1);
      const start = prev && prev.clip === s.clip && prev.end > p.start ? prev.end : p.start;
      if (p.end - start >= minPiece - 1e-6) out.push({ clip: s.clip, start: +start.toFixed(3), end: +p.end.toFixed(3), why: s.why });
    }
  }
  return out;
}

/**
 * Word times fitted to the sound (the montage side of SA's on-device timing, lib/montage/vad-timings.ts): whisper.cpp's DTW gives a good
 * START of each word but no end — the end used to run on to the next word (up to 1 s), so captions hung in the pauses, the pause cutter
 * did not see pauses under a second, and the last word of a piece fell out of the captions. Here every word ends where its stretch of
 * speech ends, and a start that sits in silence moves (at most 0.4 s) onto the speech. Ends only shrink, starts only move forward.
 * `regions`: spoken stretches of the same audio (speechRegions). Without regions the words come back as they are.
 */
export function fitWordsToSound<W extends { start: number; end: number }>(words: readonly W[], regions: readonly Span[]): W[] {
  if (!regions.length) return words.map((w) => ({ ...w }));
  const at = (t: number) => regions.find((r) => t >= r.start - 0.06 && t <= r.end + 0.06);
  const out = words.map((w) => ({ ...w }));
  for (let i = 0; i < out.length; i++) {
    const w = out[i], nextStart = out[i + 1]?.start ?? Infinity;
    let start = w.start;
    if (!at(start)) {
      const r = regions.find((x) => x.start > start && x.start - start <= 0.4 && x.start < Math.min(w.end, nextStart));
      if (r) start = r.start;
    }
    const own = at(start);
    let end = w.end;
    if (own && own.end + 0.05 < end) end = own.end + 0.05;
    end = Math.min(end, nextStart);
    out[i] = { ...w, start: +start.toFixed(3), end: +Math.max(start + 0.08, end).toFixed(3) };
  }
  return out;
}
