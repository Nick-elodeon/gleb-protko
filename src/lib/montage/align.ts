import { keyOf, similarity } from './glossary';
import type { Word } from './types';

const GAP = 0.9;
const MATCH_FLOOR = 0.45;

/**
 * Put the words of a known script onto recognised timings.
 * Text comes from the script, time comes from recognition; script words with no counterpart
 * share the gap between their neighbours in proportion to their length.
 * `pairs` lists what recognition heard for each matched word, for hidden learning.
 */
export function alignScript(heard: Word[], script: string): { words: Word[]; pairs: Array<[string, string]> } {
  // a lone dash or bullet from a transcript is not a word: it would otherwise become a caption of its own
  const tokens = script.split(/\s+/u).filter(t => /[\p{L}\p{N}]/u.test(t));
  const n = tokens.length, m = heard.length;
  if (!n || !m) return { words: heard, pairs: [] };
  const tk = tokens.map(keyOf), hk = heard.map(w => keyOf(w.text));

  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const back = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1 diag, 2 up (script gap), 3 left (heard gap)
  for (let i = 1; i <= n; i++) { cost[i][0] = i * GAP; back[i][0] = 2; }
  for (let j = 1; j <= m; j++) { cost[0][j] = j * GAP; back[0][j] = 3; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const s = similarity(tk[i - 1], hk[j - 1]);
    const diag = cost[i - 1][j - 1] + (s >= MATCH_FLOOR ? 1 - s : 1.6);
    const up = cost[i - 1][j] + GAP, left = cost[i][j - 1] + GAP;
    if (diag <= up && diag <= left) { cost[i][j] = diag; back[i][j] = 1; }
    else if (up <= left) { cost[i][j] = up; back[i][j] = 2; }
    else { cost[i][j] = left; back[i][j] = 3; }
  }

  const match: Array<number | null> = Array(n).fill(null);
  for (let i = n, j = m; i > 0 || j > 0;) {
    const b = back[i][j];
    if (b === 1) { if (similarity(tk[i - 1], hk[j - 1]) >= MATCH_FLOOR) match[i - 1] = j - 1; i--; j--; }
    else if (b === 2) i--; else j--;
  }

  const t0 = heard[0].start, t1 = heard[m - 1].end;
  const out: Word[] = [], pairs: Array<[string, string]> = [];
  let i = 0;
  while (i < n) {
    const j = match[i];
    if (j !== null) {
      out.push({ id: 0, text: tokens[i], start: heard[j].start, end: heard[j].end, raw: heard[j].text });
      if (keyOf(heard[j].text) !== tk[i] || heard[j].text.replace(/[^\p{L}\p{N}€]/gu, '') !== tokens[i].replace(/[^\p{L}\p{N}€]/gu, '')) pairs.push([heard[j].text, tokens[i]]);
      i++; continue;
    }
    let e = i; while (e < n && match[e] === null) e++;
    const prevEnd = out.length ? out[out.length - 1].end : t0;
    const nextStart = e < n ? heard[match[e]!].start : t1;
    const span = Math.max(0.05 * (e - i), nextStart - prevEnd);
    const weights = tokens.slice(i, e).map(t => Math.max(1, t.length));
    const total = weights.reduce((a, b) => a + b, 0);
    let at = prevEnd;
    for (let k = i; k < e; k++) {
      const len = span * weights[k - i] / total;
      out.push({ id: 0, text: tokens[k], start: at, end: at + len * 0.92 });
      at += len;
    }
    i = e;
  }
  // timings never run backwards: a gap filler squeezed between close neighbours must not start before the word ahead of it
  for (let k = 1; k < out.length; k++) {
    if (out[k].start < out[k - 1].start) out[k] = { ...out[k], start: out[k - 1].start };
    if (out[k].end < out[k].start) out[k] = { ...out[k], end: out[k].start + 0.05 };
  }
  return { words: out.map((w, k) => ({ ...w, id: k })), pairs };
}
