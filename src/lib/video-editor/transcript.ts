/**
 * Text → timed words. The timing of a transcript that has none (Gemini returns text only, a person pastes a script)
 * is laid over the voiced parts of the clip's own audio; words are spread by length. Pure and deterministic.
 */
import type { Word } from "@/lib/montage/types";
import type { Span } from "./audio";

export type TimedLine = { start: number; end: number; text: string };

const tokens = (s: string) => s.replace(/\s+/gu, " ").trim().split(" ").filter(Boolean);

/**
 * Spread `text` over `spans` (voiced intervals); with no spans, over [0, duration]. Longer words take longer.
 * Every word is inside the clip and inside a span (when spans are given); ids start at `firstId`.
 */
export function wordsFromText(text: string, duration: number, spans: readonly Span[] = [], firstId = 0): Word[] {
  const toks = tokens(text);
  if (!toks.length || !(duration > 0)) return [];
  const voiced = (spans.length ? spans : [{ start: 0, end: duration }]).map((s) => ({ start: Math.max(0, s.start), end: Math.min(duration, s.end) })).filter((s) => s.end - s.start > 0.02);
  const area = voiced.length ? voiced : [{ start: 0, end: duration }];
  const weights = toks.map((t) => Math.max(2, t.replace(/[^\p{L}\p{N}]/gu, "").length) + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const span = area.reduce((n, s) => n + (s.end - s.start), 0);
  // word i occupies [from, to) in "voiced seconds"; map voiced seconds back onto the timeline
  const at = (v: number) => {
    let left = v;
    for (const s of area) { const len = s.end - s.start; if (left <= len + 1e-9) return s.start + Math.min(left, len); left -= len; }
    return area.at(-1)!.end;
  };
  const words: Word[] = [];
  let acc = 0;
  toks.forEach((tk, i) => {
    const from = (acc / total) * span; acc += weights[i];
    const to = (acc / total) * span;
    const start = at(from);
    // a word never straddles a pause: its end stays inside the voiced span it starts in
    const home = area.find((s) => start >= s.start - 1e-9 && start <= s.end + 1e-9) ?? area.at(-1)!;
    const end = Math.max(start + 0.05, Math.min(duration, home.end, at(to) - 0.03));
    words.push({ id: firstId + i, text: tk, raw: tk, start: Math.min(start, duration - 0.05), end: Math.min(duration, Math.max(end, start + 0.05)) });
  });
  return words;
}

const clock = /^(?:(\d+):)?(\d{1,2}):(\d{2})(?:[.,](\d{1,3}))?$/u;
const secOf = (s: string): number | null => {
  const m = clock.exec(s.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number(m[4].padEnd(3, "0")) / 1000 : 0);
};

/**
 * SRT / WebVTT blocks («00:00:01,000 --> 00:00:03,500» + text) or lines starting with a time («0:07 текст»).
 * Returns null when the text has no timing: the caller then spreads it by `wordsFromText`.
 */
export function parseTimedTranscript(raw: string): TimedLine[] | null {
  const text = raw.replace(/\r/gu, "").replace(/^WEBVTT.*\n/u, "");
  const lines: TimedLine[] = [];
  const arrow = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)/u;
  const rows = text.split("\n");
  for (let i = 0; i < rows.length; i++) {
    const m = arrow.exec(rows[i]);
    if (!m) continue;
    const a = secOf(m[1]), b = secOf(m[2]);
    const body: string[] = [];
    for (i++; i < rows.length && rows[i].trim() !== ""; i++) body.push(rows[i].trim());
    if (a !== null && b !== null && b > a && body.length) lines.push({ start: a, end: b, text: body.join(" ") });
  }
  if (lines.length) return lines;
  const stamped: Array<{ at: number; text: string }> = [];
  for (const row of rows) {
    const m = /^\s*\[?([\d:.,]+)\]?\s+(.+)$/u.exec(row);
    const at = m ? secOf(m[1]) : null;
    if (m && at !== null) stamped.push({ at, text: m[2].trim() });
  }
  if (stamped.length >= 2) return stamped.map((s, i) => ({ start: s.at, end: stamped[i + 1]?.at ?? s.at + 4, text: s.text })).filter((l) => l.end > l.start);
  return null;
}

/** Words from timed lines: each line's words are spread across that line only. */
export function wordsFromLines(lines: readonly TimedLine[], duration: number): Word[] {
  const words: Word[] = [];
  for (const l of lines) {
    if (l.start >= duration) continue;
    words.push(...wordsFromText(l.text, Math.min(duration, l.end), [{ start: l.start, end: Math.min(duration, l.end) }], words.length));
  }
  return words;
}

/** Any pasted text → words: timed if it carries times, otherwise spread over speech/clip. */
export function wordsFromPaste(raw: string, duration: number, spans: readonly Span[] = []): Word[] {
  const timed = parseTimedTranscript(raw);
  return timed ? wordsFromLines(timed, duration) : wordsFromText(raw, duration, spans);
}

/** Timed lines for the planner (text and times only — never audio, never frames). */
export function linesForPlanner(words: readonly Word[], maxChars = 90): TimedLine[] {
  const out: TimedLine[] = [];
  let cur: Word[] = [];
  const flush = () => { if (cur.length) { out.push({ start: +cur[0].start.toFixed(2), end: +cur.at(-1)!.end.toFixed(2), text: cur.map((w) => w.text).join(" ") }); cur = []; } };
  for (const w of words) {
    const len = cur.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length;
    if (cur.length && (len > maxChars || /[.!?…]$/u.test(cur.at(-1)!.text))) flush();
    cur.push(w);
  }
  flush();
  return out.slice(0, 200);
}
