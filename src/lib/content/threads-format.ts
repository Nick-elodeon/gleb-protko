/**
 * Layout of Threads texts (ported from Social Assist `src/lib/threads-format.ts`, THR-FMT v1): paragraphs, keycap lists, the hook alone on
 * line 1, the closing question alone on the last line. Pure functions, no I/O.
 * Adapted to the panel: the experts' limit of the panel (06.12, К-1) stays — at most ONE decorative emoji (keycap numbers of a list are
 * not counted); SA allowed 1–3. The length rule is the panel's (`threadsLength`: characters, an emoji by its bytes).
 */
import { THREADS_MAX_CHARS, THREADS_TARGET_CHARS } from "./threads-rules";

export const THREADS_FORMAT_VERSION = 1;
export const THREADS_MAX_EMOJIS = 1;

export const THREADS_FORMAT_RULES = `THREADS FORMAT v1 (вёрстка каждого текста Threads; правила слов и фактов выше остаются в силе):
- Строка 1 — крючок, одна на своей строке. Затем пустая строка.
- Дальше короткие абзацы по 1–2 предложения, между ними одна пустая строка. Никогда не сплошная стена текста.
- Список из 2–4 пунктов — цифрами-клавишами в начале строки: 1️⃣ 2️⃣ 3️⃣ 4️⃣, один пункт на строку, других маркеров нет.
- Не больше ${THREADS_MAX_EMOJIS} эмодзи на весь пост (цифры списка не считаются), только там, где он добавляет смысл (товар, ощущение, сезон), в конце строки; никогда несколько подряд, внутри слова или вместо слова. Нет естественного места — эмодзи нет.
- Финальный вопрос или позиция стоит отдельно на последней строке, после пустой строки.
- Объём: цель до ${THREADS_TARGET_CHARS} знаков вместе с переносами, жёсткий предел ${THREADS_MAX_CHARS} (эмодзи и цифра-клавиша считаются по байтам).
- Никаких #️⃣, хэштегов и ссылок.`;

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** Cuts to at most `max` UTF-16 units without splitting a surrogate pair, a keycap or another emoji sequence. */
function cutClean(text: string, max: number): string {
  if (text.length <= max) return text;
  if (segmenter) {
    let out = "";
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
  if (typeof value !== "string") return "";
  const lines = value.replace(/\r\n?|\u2028|\u2029/g, "\n").split("\n").map((line) => line.replace(/[^\S\n]+/g, " ").trim());
  const joined = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return cutClean(joined, max).trim();
}

/** The words of a text in lower case, letter runs only: digits, emojis, list markers and punctuation are ignored. */
export function lettersOf(text: string): string[] {
  return text.normalize("NFC").toLowerCase().match(/\p{L}+/gu) ?? [];
}

export function sameWords(a: string, b: string): boolean {
  const left = lettersOf(a), right = lettersOf(b);
  return left.length === right.length && left.every((word, index) => word === right[index]);
}

const PART = String.raw`\p{Extended_Pictographic}(?:️|[\u{1F3FB}-\u{1F3FF}])?`;
/** One emoji: a pictograph with its variation selector or skin tone, joined sequences (ZWJ) included, or a flag. */
const EMOJI = String.raw`(?![©®™])${PART}(?:‍${PART})*|\p{Regional_Indicator}{1,2}`;
/** Keycap digits 1-4 (kept), any other keycap (stripped), or one emoji sequence (stripped). */
const DECORATION = new RegExp(String.raw`([1-4]️?⃣)|[0-9#*]️?⃣|${EMOJI}`, "gu");

/** Emojis in the text, keycap numbers not counted. */
export function emojiCount(text: string): number {
  let count = 0;
  for (const match of text.matchAll(DECORATION)) if (!match[1] && !/^[0-9#*]️?⃣$/u.test(match[0])) count++;
  return count;
}

/** Removes decorative emojis (and any keycap except 1-4) and keeps every line. The fallback when a laid-out post is over the limit. */
export function stripDecorations(text: string): string {
  const stripped = text.replace(DECORATION, (_all, keycap: string | undefined) => keycap ?? "");
  return keepPostLines(stripped.split("\n").map((line) => line.replace(/[ ]+([,.;:!?…])/g, "$1")).join("\n"), Number.MAX_SAFE_INTEGER);
}

/** Keeps the first `max` decorative emojis, removes the rest (keycaps 1-4 always stay). Words never change. */
export function capEmojis(text: string, max = THREADS_MAX_EMOJIS): string {
  let seen = 0;
  const out = text.replace(DECORATION, (all, keycap: string | undefined) => {
    if (keycap) return keycap;
    if (/^[0-9#*]️?⃣$/u.test(all)) return "";
    seen++;
    return seen <= max ? all : "";
  });
  return seen <= max ? text : keepPostLines(out.split("\n").map((line) => line.replace(/[ ]+([,.;:!?…])/g, "$1")).join("\n"), Number.MAX_SAFE_INTEGER);
}

/** A post that already has paragraphs (an empty line). */
export const isFormatted = (text: string): boolean => /\n[^\S\n]*\n/.test(text);
