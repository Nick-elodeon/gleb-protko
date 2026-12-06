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
  // lv
  "pimp", "pizd", "dirst", "maukas", "mauka", "pidar", "huj", "hui", "bļa", "blja", "nahuj",
  // en
  "fuck", "shit", "bitch", "cunt", "dick", "asshole", "bastard", "motherf",
];
/** Short roots match only at the start of the word (so «судак», «дирижёр» stay clean). */
const PREFIX_ONLY = new Set(["dirst", "dick", "ёб", "еби", "ебу", "ебё", "huj", "hui", "pimp"]);
/** Whole words only (their roots are parts of clean words: «sūdzība», «sudrabs»). */
const EXACT = new Set(["sūds", "sūdi", "sūdu", "sūdā", "suds", "sudi", "dirsa", "dirsu", "dirsā", "kuce", "kuces"]);

export function isProfane(word: string): boolean {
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
 * Speech without pauses, by the recognised words (not by loudness, which split noisy shots into 0.3 s shreds):
 * a piece with speech is cut only where the gap between two words is longer than `maxGap`; swear words are cut out
 * whole; every kept part keeps `pad` of air and is at least `minPiece` long. Pieces without words stay as they are.
 */
export function tightenByWords(segs: readonly Seg[], wordsOf: (clip: number) => readonly TimedWord[], maxGap = 0.6, pad = 0.12, minPiece = 0.8): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    const inside = wordsOf(s.clip).filter((w) => w.end > s.start && w.start < s.end);
    if (!inside.length) { out.push({ ...s }); continue; }
    const runs: Span[] = [];
    let cur: Span | null = null;
    for (const w of inside) {
      if (isBadWord(w)) { if (cur) { runs.push(cur); cur = null; } continue; }
      if (cur && w.start - cur.end <= maxGap) cur.end = Math.max(cur.end, w.end);
      else { if (cur) runs.push(cur); cur = { start: w.start, end: w.end }; }
    }
    if (cur) runs.push(cur);
    if (!runs.length) continue;
    const bad = inside.filter(isBadWord);
    const parts = runs.map((r, i) => {
      // air around the words, never into a neighbouring swear word or past the piece
      const prevBad = bad.filter((b) => b.end <= r.start).pop();
      const nextBad = bad.find((b) => b.start >= r.end);
      let start = Math.max(s.start, r.start - pad, prevBad ? prevBad.end + 0.02 : -1);
      let end = Math.min(s.end, r.end + pad, nextBad ? nextBad.start - 0.02 : Infinity);
      if (i === 0 && !prevBad && r.start - s.start <= maxGap) start = s.start;
      if (i === runs.length - 1 && !nextBad && s.end - r.end <= maxGap) end = s.end;
      return { start, end };
    });
    for (const p of parts) {
      if (p.end - p.start < minPiece) {
        const grow = (minPiece - (p.end - p.start)) / 2;
        p.start = Math.max(s.start, p.start - grow); p.end = Math.min(s.end, p.end + grow);
      }
      out.push({ clip: s.clip, start: +p.start.toFixed(3), end: +p.end.toFixed(3), why: s.why });
    }
  }
  return out;
}
