/**
 * Guard against Whisper's repetition / hallucination loops (owner 08.12: an 18 s Latvian clip came back as «ka varu,» ×100 — 109
 * captions, dozens stacked at 18.4 s). Applied to EVERY source of words — the browser's Whisper, the server's whisper.cpp, the stored
 * background words (asset_speech) and the cloud text — before anything becomes captions:
 *   - words past the end of the audio are dropped, times are clamped inside it;
 *   - the same 1–4-word phrase said more than 3 times in a row is a loop: the first time stays, the rest is dropped;
 *   - 4+ words stacked on one moment (same start) or with zero length are dropped;
 *   - a compression ratio that is too high (zlib-style, the production Whisper threshold 2.4) marks that stretch bad. It is measured per
 *     30 s of speech, as Whisper measures it per decoding window (12.12: over a whole 4:19 reel the ratio of plain varied speech grows past
 *     2.4 only because the text is long — the whole reel was flagged and decoded again with beam 5, the build sat at «speech» 12+ min).
 * Every dropped stretch is returned as a span «не распознано»; `significant` says the result should be recognised again (server,
 * beam search) before it is used. Also the transcription windows for the browser (speech stretches only — the VAD). Pure.
 */
export type GWord = { text: string; start: number; end: number };
export type GuardSpan = { start: number; end: number };
export type GuardResult<W extends GWord> = {
  words: W[];
  /** stretches whose words were dropped: «не распознано» */
  spans: GuardSpan[];
  dropped: number;
  total: number;
  /** compression ratio of the text as heard (before the guard): the highest of its 30 s windows */
  compression: number;
  /** a loop / stack / too-repetitive text took a real part of the result: recognise again before using it */
  significant: boolean;
};

/** Whisper's production thresholds (openai/whisper transcribe.py): compression_ratio_threshold 2.4. */
export const COMPRESSION_LIMIT = 2.4;
/** Whisper's decoding window: the compression ratio is measured per window of this many seconds, never over a long text as a whole. */
export const COMPRESSION_WINDOW_SEC = 30;
const LOOP_MIN_REPEATS = 4; // «repeated more than 3 times in a row»
const STACK_MIN = 4;

const norm = (t: string) => t.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The compression ratio of a text as Whisper measures it (bytes / zlib-compressed bytes), approximated in pure code with an LZ77 parse
 * (32 KB window, matches of 3+ bytes; costs as deflate spends them). Ordinary speech sits near 1.2–1.8, a loop far above 2.4.
 */
export function compressionRatio(text: string): number {
  const bytes = new TextEncoder().encode(text);
  const n = bytes.length;
  if (n < 24) return 1;
  const last = new Map<number, number[]>();
  let cost = 0;
  for (let i = 0; i < n; ) {
    let best = 0;
    if (i + 2 < n) {
      const key = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
      const list = last.get(key);
      if (list) for (let k = list.length - 1, tried = 0; k >= 0 && tried < 32; k--, tried++) {
        const j = list[k];
        if (i - j > 32_768) break;
        let len = 0;
        while (i + len < n && bytes[j + len] === bytes[i + len] && len < 258) len++;
        if (len > best) best = len;
      }
    }
    const step = best >= 3 ? best : 1;
    cost += best >= 3 ? 2.5 : 0.75; // a match ≈ 20 bits, a Huffman-coded literal ≈ 6 bits (as deflate spends them)
    for (let s = 0; s < step && i + s + 2 < n; s++) {
      const key = (bytes[i + s] << 16) | (bytes[i + s + 1] << 8) | bytes[i + s + 2];
      const list = last.get(key) ?? [];
      list.push(i + s);
      last.set(key, list);
    }
    i += step;
  }
  // zlib's own header, block and Huffman overhead: a short text never looks compressible
  return n / (cost + 8);
}

const mergeSpans = (spans: GuardSpan[]): GuardSpan[] => {
  const out: GuardSpan[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const prev = out[out.length - 1];
    if (prev && s.start <= prev.end + 0.3) prev.end = Math.max(prev.end, s.end);
    else out.push({ start: +s.start.toFixed(2), end: +s.end.toFixed(2) });
  }
  return out.map((s) => ({ start: +s.start.toFixed(2), end: +s.end.toFixed(2) }));
};

/**
 * The compression ratio per Whisper window (words grouped by their start into 30 s windows): the ratio of natural text grows with its
 * length (varied prose: 1.5 at 60 words, 2.43 at 1000), so a long recording must never be judged as one text. The windows above the limit
 * are returned as spans (first to last word). Pure.
 */
export function windowCompression(words: readonly GWord[], windowSec = COMPRESSION_WINDOW_SEC): { max: number; over: GuardSpan[] } {
  const groups = new Map<number, GWord[]>();
  for (const w of words) { const k = Math.max(0, Math.floor(w.start / windowSec)); const g = groups.get(k); if (g) g.push(w); else groups.set(k, [w]); }
  let max = words.length ? 1 : 0;
  const over: GuardSpan[] = [];
  for (const g of groups.values()) {
    const r = compressionRatio(g.map((w) => w.text).join(" "));
    max = Math.max(max, r);
    if (r > COMPRESSION_LIMIT) over.push({ start: g[0].start, end: Math.max(g[g.length - 1].end, g[g.length - 1].start + 0.1) });
  }
  return { max, over };
}

export function guardWords<W extends GWord>(input: readonly W[], opts: { duration?: number } = {}): GuardResult<W> {
  const total = input.length;
  const compression = windowCompression(input).max;
  const dur = opts.duration && opts.duration > 0 ? opts.duration : Infinity;
  const spans: GuardSpan[] = [];
  const keep = new Array<boolean>(total).fill(true);
  // 1. past the end of the audio
  const words = input.map((w) => ({ ...w, start: Math.max(0, Math.min(w.start, dur)), end: Math.max(0, Math.min(Math.max(w.end, w.start), dur)) }));
  for (let i = 0; i < total; i++) if (input[i].start >= dur - 0.02) { keep[i] = false; spans.push({ start: Math.max(0, dur - 0.5), end: dur }); }
  const n = words.map((w) => norm(w.text));
  // 2. loops: the same 1–4-word phrase more than 3 times in a row (the longest coverage wins)
  for (let i = 0; i < total; ) {
    let bestN = 0, bestK = 0;
    for (let size = 1; size <= 4; size++) {
      if (i + size > total || n.slice(i, i + size).some((x) => !x)) continue;
      let k = 1;
      while (i + (k + 1) * size <= total && n.slice(i + k * size, i + (k + 1) * size).every((x, q) => x === n[i + q])) k++;
      if (k >= LOOP_MIN_REPEATS && k * size > bestK * bestN) { bestN = size; bestK = k; }
    }
    if (!bestN) { i++; continue; }
    const from = i + bestN, to = i + bestK * bestN; // the first time stays
    for (let q = from; q < to; q++) keep[q] = false;
    spans.push({ start: words[from].start, end: Math.max(words[to - 1].end, words[to - 1].start) });
    i = to;
  }
  // 3. stacked on one moment / zero length, 4+ in a row
  for (let i = 0; i < total; ) {
    let j = i + 1;
    const zero = (w: GWord) => w.end - w.start < 0.01;
    while (j < total && (Math.abs(words[j].start - words[i].start) < 0.02 || (zero(words[j]) && zero(words[j - 1])))) j++;
    if (j - i >= STACK_MIN) { for (let q = i + 1; q < j; q++) keep[q] = false; spans.push({ start: words[i].start, end: Math.max(words[j - 1].end, words[i].start + 0.1) }); }
    i = j;
  }
  const out = words.filter((_, i) => keep[i]) as W[];
  const dropped = total - out.length;
  // what is left too repetitive after the loops and stacks are out (a loop the rules above did not catch): measured per window on the kept
  // words, so a caught loop never flags the whole window around it; its words stay (nothing proves which are wrong), the window is the
  // span to recognise again
  const cw = windowCompression(out);
  for (const o of cw.over) spans.push({ start: Math.max(0, Math.min(o.start, dur)), end: Math.max(0, Math.min(o.end, dur)) });
  const merged = mergeSpans(spans);
  const spanSec = merged.reduce((s, x) => s + (x.end - x.start), 0);
  const significant = total > 0 && (dropped / total >= 0.2 || (Number.isFinite(dur) && spanSec >= 0.15 * dur) || cw.over.length > 0);
  return { words: out, spans: merged, dropped, total, compression, significant };
}

/** The words of `primary` outside the bad spans, plus the words of `secondary` inside them (a re-recognition of those stretches). */
export function fillSpans<W extends GWord>(primary: readonly W[], spans: readonly GuardSpan[], secondary: readonly W[]): W[] {
  const inside = (w: GWord) => spans.some((s) => (w.start + w.end) / 2 >= s.start && (w.start + w.end) / 2 <= s.end);
  return [...primary.filter((w) => !inside(w)), ...secondary.filter(inside)].sort((a, b) => a.start - b.start);
}

/** «12,1–18,4 с» for the person. */
export const spansText = (spans: readonly GuardSpan[]) => spans.map((s) => `${s.start.toFixed(1).replace(".", ",")}–${s.end.toFixed(1).replace(".", ",")}`).join(", ");

/**
 * The browser's transcription windows (a VAD in front of Whisper): only stretches with speech are recognised, each alone (no text of a
 * previous window carries into the next — the loop of one window cannot spread), at most `maxSec` long (one Whisper window, never a
 * mostly-padded tail). Stretches closer than `bridgeSec` join; each window is padded a little for the first and last syllable.
 */
export function transcriptionWindows(regions: readonly GuardSpan[], duration: number, opts: { maxSec?: number; bridgeSec?: number; padSec?: number } = {}): GuardSpan[] {
  // conservative (08.12 retest): ±0.3 s and gaps under 0.8 s joined — a quiet syllable over music must not fall between two windows
  const maxSec = opts.maxSec ?? 28, bridge = opts.bridgeSec ?? 0.8, pad = opts.padSec ?? 0.3;
  const out: GuardSpan[] = [];
  for (const r of regions) {
    const cur = out[out.length - 1];
    if (cur && r.start - cur.end < bridge && r.end - cur.start <= maxSec) cur.end = r.end;
    else {
      // a stretch longer than one window is cut into equal pieces
      const pieces = Math.max(1, Math.ceil((r.end - r.start) / maxSec));
      const len = (r.end - r.start) / pieces;
      for (let k = 0; k < pieces; k++) out.push({ start: r.start + k * len, end: r.start + (k + 1) * len });
    }
  }
  return out.map((w) => ({ start: Math.max(0, w.start - pad), end: Math.min(duration, w.end + pad) })).filter((w) => w.end - w.start >= 0.2);
}

/**
 * Coverage (owner 08.12, second retest: 11 s of speech silently missing): how much of the speech the VAD hears has words. A word covers
 * its own time plus the gap to a neighbour closer than `bridgeSec` (a phrase); a stretch of speech of at least `minGapSec` with no words
 * is «не распознано». `share` = covered / speech seconds.
 */
export function speechCoverage(words: readonly GWord[], regions: readonly GuardSpan[], opts: { bridgeSec?: number; minGapSec?: number } = {}): { speechSec: number; coveredSec: number; share: number; uncovered: GuardSpan[] } {
  const bridge = opts.bridgeSec ?? 0.7, minGap = opts.minGapSec ?? 1.5;
  const sorted = [...words].sort((a, b) => a.start - b.start);
  const covered: GuardSpan[] = [];
  for (const w of sorted) {
    const cur = covered[covered.length - 1];
    const s = w.start - 0.15, e = Math.max(w.end, w.start + 0.1) + 0.15;
    if (cur && s - cur.end <= bridge) cur.end = Math.max(cur.end, e);
    else covered.push({ start: s, end: e });
  }
  let speechSec = 0, coveredSec = 0;
  const uncovered: GuardSpan[] = [];
  for (const r of regions) {
    speechSec += r.end - r.start;
    let at = r.start;
    for (const c of covered) {
      if (c.end <= at || c.start >= r.end) continue;
      if (c.start > at && c.start - at >= minGap) uncovered.push({ start: at, end: Math.min(c.start, r.end) });
      coveredSec += Math.min(c.end, r.end) - Math.max(c.start, at);
      at = Math.max(at, Math.min(c.end, r.end));
    }
    if (r.end - at >= minGap) uncovered.push({ start: at, end: r.end });
  }
  // neighbouring speech stretches separated by a short pause are one missing piece for the person
  const joined: GuardSpan[] = [];
  for (const u of uncovered) {
    const prev = joined[joined.length - 1];
    if (prev && u.start - prev.end <= 0.8) prev.end = u.end;
    else joined.push({ ...u });
  }
  joined.forEach((u) => { u.start = +u.start.toFixed(2); u.end = +u.end.toFixed(2); });
  return { speechSec: +speechSec.toFixed(2), coveredSec: +coveredSec.toFixed(2), share: speechSec > 0 ? Math.min(1, coveredSec / speechSec) : 1, uncovered: joined };
}

/** A real hole: at least 1.5 s of speech without words, or a fifth of all speech. */
export const coverageHole = (c: ReturnType<typeof speechCoverage>) => c.uncovered.length > 0 && (c.uncovered.some((s) => s.end - s.start >= 1.5) || c.share < 0.8);

/** «0:03–0:14» for the person. */
export const spansClock = (spans: readonly GuardSpan[]) => spans.map((s) => `${clock(s.start)}–${clock(s.end)}`).join(", ");
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
