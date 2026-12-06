/**
 * THR-FMT: layout of Threads texts (paragraphs, keycap lists, a few emojis). Pure functions, no I/O.
 * The rule text is the single source for the plan copywriter, the legacy Feed prompt and the re-layout script.
 * Never edit a released version of the rule: add THREADS_FORMAT_RULES_V2 and switch the callers.
 */

export const THREADS_FORMAT_VERSION = 1;

/** Internal safety budget, never shown to a client: the real Threads limit is 500 characters (THREADS_MAX_CHARS); the prompt asks for 470 UTF-8 bytes so a rewrite never lands on the edge. */
export const THREADS_FORMAT_BYTE_BUDGET = 470;

export const THREADS_FORMAT_RULES_V1 = `THREADS FORMAT v1 (layout of every Threads text; the words and facts rules above still apply):
- Line 1 is the hook, alone on its own line. Then an empty line.
- Short paragraphs of 1-2 sentences, separated by one empty line. Never a wall of text.
- A list of 2-4 points uses keycap numbers at the start of each line: 1️⃣ 2️⃣ 3️⃣ 4️⃣, one point per line, no other bullets.
- 1 to 3 emojis in the whole post, only where they add meaning (the product, the feeling, the season), at the end of a line or before a list, never several in a row, never inside a word, never in place of a word. A post without a natural place for an emoji has none.
- The closing question or position stands alone on the last line, after an empty line.
- Budget: the whole post including line breaks and emojis is at most ${THREADS_FORMAT_BYTE_BUDGET} bytes in UTF-8. A Cyrillic or Latvian accented letter is 2 bytes, an emoji 4 bytes, a keycap number 7 bytes. For Russian and Latvian this is about 230 letters.
- Never use #️⃣, hashtags or links. A handful of emojis that mean something is not an "emoji string".`;

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** Cuts to at most `max` UTF-16 units without splitting a surrogate pair, a keycap or another emoji sequence. */
function cutClean(text: string, max: number): string {
  if (text.length <= max) return text;
  if (segmenter) {
    let out = '';
    for (const { segment } of segmenter.segment(text)) {
      if (out.length + segment.length > max) break;
      out += segment;
    }
    return out;
  }
  let end = max;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return text.slice(0, end);
}

/**
 * Normalises a Threads text but keeps its lines: CRLF becomes LF, spaces and tabs inside a line collapse, every line is trimmed,
 * three or more line breaks become one empty line. Total length is cut to `max` characters.
 */
export function keepPostLines(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const lines = value.replace(/\r\n?|\u2028|\u2029/g, '\n').split('\n').map(line => line.replace(/[^\S\n]+/g, ' ').trim());
  const joined = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return cutClean(joined, max).trim();
}

/** The words of a text in lower case, as letter runs only: digits, emojis, list markers and punctuation are ignored. */
export function lettersOf(text: string): string[] {
  return text.normalize('NFC').toLowerCase().match(/\p{L}+/gu) ?? [];
}

export function sameWords(a: string, b: string): boolean {
  const left = lettersOf(a), right = lettersOf(b);
  return left.length === right.length && left.every((word, index) => word === right[index]);
}

/**
 * The numbers of a text in order (prices, percentages, sizes): keycaps and list markers like «1)» or «2.» are ignored,
 * so «1) тёплый» → «1️⃣ тёплый» is the same, but «15%» → «50%» is not. The words guard ignores digits, this one does not.
 */
export function numbersOf(text: string): string[] {
  const plain = text.replace(/[0-9#*]\uFE0F?\u20E3/gu, ' ').replace(/(^|[\s(])[1-9][.)](?=\s|$)/gmu, '$1');
  return plain.match(/\d+(?:[.,]\d+)*/g) ?? [];
}

export function sameNumbers(a: string, b: string): boolean {
  const left = numbersOf(a), right = numbersOf(b);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

const PART = String.raw`\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?`;
/** One emoji: a pictograph with its variation selector or skin tone, joined sequences (ZWJ) included, or a flag. Neighbouring emojis stay separate. */
const EMOJI = String.raw`(?![\u00A9\u00AE\u2122])${PART}(?:\u200D${PART})*|\p{Regional_Indicator}{1,2}`;
/** Keycap digits 1-4 (kept), any other keycap (stripped), or one emoji sequence (stripped). */
const DECORATION = new RegExp(String.raw`([1-4]️?⃣)|[0-9#*]️?⃣|${EMOJI}`, 'gu');

/** Emojis in the text, keycap numbers not counted. */
export function emojiCount(text: string): number {
  let count = 0;
  for (const match of text.matchAll(DECORATION)) if (!match[1] && !/^[0-9#*]️?⃣$/u.test(match[0])) count++;
  return count;
}

/** Keycap numbers 1-4 in the text. */
export function keycapCount(text: string): number {
  return (text.match(/[1-4]️?⃣/gu) ?? []).length;
}

/**
 * Removes decorative emojis (and any keycap except 1-4) and keeps every line. The fallback when a formatted post is over the byte limit.
 */
export function stripDecorations(text: string): string {
  const stripped = text.replace(DECORATION, (_all, keycap: string | undefined) => keycap ?? '');
  return keepPostLines(stripped.split('\n').map(line => line.replace(/[ ]+([,.;:!?…])/g, '$1')).join('\n'), Number.MAX_SAFE_INTEGER);
}

/** A post that already has paragraphs (an empty line). Used to skip posts that are already laid out. */
export const isFormatted = (text: string): boolean => /\n[^\S\n]*\n/.test(text);
