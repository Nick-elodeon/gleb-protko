/**
 * Free-text editing of captions (owner 13.12: «зачем мне переписывать каждое слово отдельно»): the person rewrites the text of a caption
 * card (or of a stretch of the transcript) as one text, and the words are laid back over the same time span:
 *  — words that stay (compared without case and punctuation) keep their own times (and id, accent, the recognised `raw`);
 *  — where as many words were replaced as typed, each new word takes the time of the word it replaced (a typo fix keeps the timing);
 *  — any other new words share the time between the kept neighbours in proportion to their length;
 *  — a new line in the text is a forced line break inside the caption (`br`).
 * The card's start and end never move; cards before the edit stay, cards after it only shift their word indices. Pure.
 */
import type { MontageDoc } from "./doc";

type Word = MontageDoc["words"][number];
type Card = MontageDoc["cards"][number];
type Docish = { words: Word[]; cards: Card[]; overlays?: MontageDoc["overlays"] };

/** Shortest time a new word gets when the words are spread (seconds). */
export const MIN_WORD_SEC = 0.06;
const MAX_WORDS = 3000;
const MAX_CELLS = 2_000_000;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** The text of words `a..b` as the person edits it: words joined by spaces, a forced line break as a new line. */
export function wordsText(words: readonly Word[], a: number, b: number): string {
  let out = "";
  for (let i = a; i <= b && i < words.length; i++) {
    const w = words[i];
    out += w.text;
    if (i < b) out += w.br ? "\n" : " ";
  }
  return out;
}
/** Which word (0-based, within the text) the caret is in; at a gap or a line start it is the word that follows, at the very end the last one. */
export function wordIndexAt(text: string, caret: number): number {
  const before = text.slice(0, Math.max(0, Math.min(caret, text.length)));
  const n = before.split(/\s+/).filter(Boolean).length;
  return /\s$/.test(before) || before === "" ? n : n - 1;
}

export const cardEditText = (words: readonly Word[], card: Pick<Card, "from" | "to">) => wordsText(words, card.from, card.to);

type Tok = { text: string; br: boolean };
/** The typed text as tokens: whitespace splits words, a new line marks a line break after the word before it. */
export function textTokens(text: string): Tok[] {
  const out: Tok[] = [];
  for (const line of text.replace(/\r/gu, "").split("\n")) {
    const parts = line.split(/\s+/u).filter(Boolean);
    for (const p of parts) out.push({ text: p.slice(0, 80), br: false });
    if (parts.length) out[out.length - 1].br = true;
  }
  if (out.length) out[out.length - 1].br = false;
  return out;
}
const normalText = (toks: readonly Tok[]) => toks.map((x, i) => x.text + (i < toks.length - 1 ? (x.br ? "\n" : " ") : "")).join("");
/** Words compared for «unchanged»: case and punctuation do not count («Robert,» = «robert»). */
const key = (s: string) => s.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") || s;

type OldTok = { word: number; part: number; parts: number; text: string; start: number; end: number };
type NewTok = Tok & { src: number; sub: boolean; start: number; end: number };

/** Longest common subsequence of two key lists: matched index pairs in order (none when the edit is too large to compare). */
function lcs(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  const n = a.length, m = b.length;
  if (!n || !m || n * m > MAX_CELLS) return [];
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i * (m + 1) + j] = a[i] === b[j] ? dp[(i + 1) * (m + 1) + j + 1] + 1 : Math.max(dp[(i + 1) * (m + 1) + j], dp[i * (m + 1) + j + 1]);
  }
  const out: Array<[number, number]> = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([i, j]); i++; j++; }
    else if (dp[(i + 1) * (m + 1) + j] >= dp[i * (m + 1) + j + 1]) i++;
    else j++;
  }
  return out;
}

export type WordEdit<T> = {
  doc: T;
  /** false: the text is the same (or the edit is refused) and `doc` is the very same object */
  changed: boolean;
  /** single words the person corrected (recognised → typed), for the business glossary */
  corrections: Array<{ from: string; to: string }>;
  reason?: "empty" | "too_many";
};

/**
 * Replaces words `a..b` (indices) by the typed text, keeping times as described above. The text spans exactly the time of those words
 * (from the first word's start to the last word's end). An empty text is refused (`reason: "empty"`).
 */
export function replaceWords<T extends Docish>(doc: T, a: number, b: number, text: string): WordEdit<T> {
  const same: WordEdit<T> = { doc, changed: false, corrections: [] };
  if (a < 0 || b < a || b >= doc.words.length) return same;
  const toks = textTokens(text);
  if (!toks.length) return { ...same, reason: "empty" };
  if (normalText(toks) === wordsText(doc.words, a, b)) return same;
  if (doc.words.length - (b - a + 1) + toks.length > MAX_WORDS) return { ...same, reason: "too_many" };

  // the old words as tokens (a translated caption word can hold a few words): each token takes a share of its word's time
  const old: OldTok[] = [];
  for (let i = a; i <= b; i++) {
    const w = doc.words[i];
    const parts = w.text.split(/\s+/u).filter(Boolean);
    const total = parts.reduce((n, p) => n + Math.max(1, p.length), 0);
    let at = w.start;
    parts.forEach((p, k) => {
      const len = (w.end - w.start) * Math.max(1, p.length) / total;
      old.push({ word: i, part: k, parts: parts.length, text: p, start: at, end: k === parts.length - 1 ? w.end : at + len });
      at += len;
    });
  }
  const lo = doc.words[a].start, hi = doc.words[b].end;
  const nt: NewTok[] = toks.map((x) => ({ ...x, src: -1, sub: false, start: 0, end: 0 }));
  const anchors = lcs(old.map((o) => key(o.text)), nt.map((x) => key(x.text)));
  const take = (j: number, o: number, sub: boolean) => { nt[j].src = o; nt[j].sub = sub; nt[j].start = old[o].start; nt[j].end = old[o].end; };
  // between two kept words: as many typed as replaced → one for one (each takes the time of the word it replaced)
  let po = -1, pn = -1;
  for (const [o, j] of [...anchors, [old.length, nt.length] as [number, number]]) {
    const go = o - po - 1, gn = j - pn - 1;
    if (go > 0 && go === gn) for (let k = 1; k <= gn; k++) take(pn + k, po + k, true);
    if (o < old.length) take(j, o, false);
    po = o; pn = j;
  }
  // the other new words share the time between their kept neighbours; too little time → the neighbour joins the share
  for (;;) {
    let fixed = true;
    for (let s = 0; s < nt.length; s++) {
      if (nt[s].src >= 0) continue;
      let e = s;
      while (e + 1 < nt.length && nt[e + 1].src < 0) e++;
      const from = s > 0 ? nt[s - 1].end : lo, to = e < nt.length - 1 ? nt[e + 1].start : hi;
      if (to - from < MIN_WORD_SEC * (e - s + 1) - 1e-9 && (s > 0 || e < nt.length - 1)) {
        // the longer neighbour gives up its own time
        const left = s > 0 ? nt[s - 1] : null, right = e < nt.length - 1 ? nt[e + 1] : null;
        const give = !right || (left && left.end - left.start >= right.end - right.start) ? left! : right;
        give.src = -1; give.sub = false;
        fixed = false;
        break;
      }
      s = e;
    }
    if (fixed) break;
  }
  for (let s = 0; s < nt.length; s++) {
    if (nt[s].src >= 0) continue;
    let e = s;
    while (e + 1 < nt.length && nt[e + 1].src < 0) e++;
    const from = s > 0 ? nt[s - 1].end : lo;
    let to = e < nt.length - 1 ? nt[e + 1].start : hi;
    if (to - from < MIN_WORD_SEC * (e - s + 1)) to = from + MIN_WORD_SEC * (e - s + 1);
    const run = nt.slice(s, e + 1), total = run.reduce((n, x) => n + Math.max(1, x.text.length), 0);
    let at = from;
    run.forEach((x, k) => { const len = (to - from) * Math.max(1, x.text.length) / total; x.start = at; x.end = k === run.length - 1 ? to : at + len; at += len; });
    s = e;
  }

  // back to words: an old word met whole and in order keeps itself (id, accent, raw); anything else is a new word
  let nextId = doc.words.reduce((n, w) => Math.max(n, w.id), -1) + 1;
  const made: Word[] = [], owner: number[] = [], corrections: WordEdit<T>["corrections"] = [];
  for (let j = 0; j < nt.length; j++) {
    const x = nt[j];
    const o = x.src >= 0 ? old[x.src] : null;
    if (o && o.part === 0 && nt.slice(j, j + o.parts).every((y, k) => y.src === x.src + k)) {
      const run = nt.slice(j, j + o.parts), w = doc.words[o.word];
      const txt = run.map((y) => y.text).join(" ").slice(0, 80), br = run[run.length - 1].br;
      if (txt === w.text && br === !!w.br) made.push(w);
      else {
        const { br: _old, ...rest } = w;
        void _old;
        made.push({ ...rest, text: txt, raw: txt !== w.text ? (w.raw ?? w.text) : w.raw, ...(br ? { br: true } : {}) });
        if (o.parts === 1 && run.some((y) => y.sub) && key(txt) !== key(w.text)) corrections.push({ from: w.raw ?? w.text, to: txt });
      }
      owner.push(o.word);
      j += o.parts - 1;
      continue;
    }
    let start = r3(x.start), end = r3(x.end);
    if (end <= start) end = r3(start + 0.001);
    const w = o ? doc.words[o.word] : null;
    made.push({ id: nextId++, text: x.text, start, end, ...(w?.emphasis ? { emphasis: true } : {}), ...(w?.emphasisSet ? { emphasisSet: true } : {}), ...(x.br ? { br: true } : {}) });
    // a new word belongs to the card of the old word it sits in time (nearest by the middle)
    const mid = (start + end) / 2;
    let best = a, bd = Infinity;
    for (let i = a; i <= b; i++) {
      const v = doc.words[i], d = mid < v.start ? v.start - mid : mid > v.end ? mid - v.end : 0;
      if (d < bd) { bd = d; best = i; }
    }
    owner.push(o ? o.word : best);
  }
  // owners must not go back in time (the cards stay in order)
  for (let k = 1; k < owner.length; k++) if (owner[k] < owner[k - 1]) owner[k] = owner[k - 1];

  const m = made.length, delta = m - (b - a + 1);
  const words = [...doc.words.slice(0, a), ...made, ...doc.words.slice(b + 1)];
  const cards: Card[] = [];
  for (const c of doc.cards) {
    if (c.to < a) { cards.push(c); continue; }
    if (c.from > b) { cards.push({ ...c, from: c.from + delta, to: c.to + delta }); continue; }
    let first = -1, last = -1;
    owner.forEach((ow, p) => { if (ow >= c.from && ow <= c.to) { if (first < 0) first = a + p; last = a + p; } });
    const from = c.from < a ? c.from : first >= 0 ? first : c.to > b ? b + 1 + delta : -1;
    const to = c.to > b ? c.to + delta : last >= 0 ? last : c.from < a ? a - 1 : -1;
    if (from < 0 || to < from) continue; // every word of this card was removed: the card goes
    cards.push({ ...c, from, to });
  }
  const overlays = doc.overlays?.map((ov) => {
    const s = ov.source;
    if (!s || (s.wordFrom === undefined && s.wordTo === undefined)) return ov;
    const sh = (i: number | undefined) => (i === undefined || i <= b ? i : i + delta);
    return { ...ov, source: { ...s, wordFrom: sh(s.wordFrom), wordTo: sh(s.wordTo) } };
  });
  return { doc: { ...doc, words, cards, ...(overlays ? { overlays } : {}) }, changed: true, corrections };
}

/**
 * The typed text of one caption card. The card keeps its place and length on the timeline; an empty text hides the card (its words
 * stay in the transcript, «Показать титр» brings it back).
 */
export function editCardText<T extends Docish>(doc: T, cardId: string, text: string): WordEdit<T> & { hidden?: boolean } {
  const card = doc.cards.find((c) => c.id === cardId);
  if (!card) return { doc, changed: false, corrections: [] };
  if (!text.trim()) {
    if (card.hidden) return { doc, changed: false, corrections: [] };
    return { doc: { ...doc, cards: doc.cards.map((c) => (c.id === cardId ? { ...c, hidden: true } : c)) }, changed: true, corrections: [], hidden: true };
  }
  return replaceWords(doc, card.from, card.to, text);
}
