/**
 * The human name of a post, the same everywhere it is listed (post page header, Queue, calendar cards, home overview) — lead 09.12:
 * the Queue showed the raw brief «Тема: … Крючок (первая строка / первые 1,5 секунды): …». Order: the plan idea's title → the first line
 * of the brief without its service prefixes → the first line of the caption → (the caller's) format word. Pure.
 */

/** «Тема:» / «Tēma:» / «Topic:» at the start of a brief line (the plan's briefs, pure.ts ideaBrief / ideaPostBrief). */
const TOPIC = /^(?:Тема|Tēma|Topic)\s*:\s*/iu;
/** «Крючок (первая строка / первые 1,5 секунды):», «Смысл крючка (…):», «Hook:» — a service label, never a title. */
const HOOK = /(?:^|\s)(?:Крючок|Смысл крючка|Āķis|Hook)\s*(?:\([^)]*\))?\s*:\s*/iu;
/** «Сделай карусель на тему «X»» (a brief from a trend card): the topic in the quotes. */
const ON_TOPIC = /(?:на тему|par tēmu|about)\s*[«“"]([^»”"]{2,})[»”"]/iu;

const oneLine = (s: string) => s.replace(/\s+/gu, " ").trim();
const firstLine = (s: string | null | undefined) => (s ?? "").split(/\r?\n/u).map((l) => l.trim()).find(Boolean) ?? "";

/** The topic of a brief as a short name: «Тема: Сауна зимой. Крючок (…): …» → «Сауна зимой». Empty when the brief has no text. */
export function briefTitle(brief: string | null | undefined): string {
  let line = firstLine(brief);
  if (!line) return "";
  const quoted = ON_TOPIC.exec(line);
  if (quoted) return oneLine(quoted[1]);
  const hook = HOOK.exec(line);
  if (hook) {
    const before = line.slice(0, hook.index).trim();
    // «Крючок (…): X» alone on the line → X; «Тема: T. Крючок (…): X» → «Тема: T.»
    line = before || line.slice(hook.index + hook[0].length);
  }
  if (TOPIC.test(line)) {
    line = line.replace(TOPIC, "");
    // ideaBrief keeps the rest of the brief on the same line: the topic ends at its first full stop
    const stop = /\.(?:\s|$)/u.exec(line);
    if (stop) line = line.slice(0, stop.index);
  }
  return oneLine(line).replace(/[.:;,\s]+$/u, "");
}

/** True when the brief's first line is a structured one («Тема: …», «Крючок (…): …», «на тему «…»») — its topic is a real name. */
const structured = (brief: string | null | undefined) => { const l = firstLine(brief); return !!l && (TOPIC.test(l) || HOOK.test(l) || ON_TOPIC.test(l)); };
/** «сделай карусель про сауну» → «Сделай карусель про сауну»: a name starts with a capital letter. */
const capital = (s: string) => (s ? s[0].toLocaleUpperCase() + s.slice(1) : s);

/**
 * The name without the format fallback (callers add their own word for «no name»). Round 2: a free request typed by the person
 * («карусель про зимнюю сауну, 5 слайдов») is not a name — the caption's first line comes before it.
 */
export function namedPostTitle(p: { ideaTitle?: string | null; brief?: string | null; caption?: string | null }): string {
  const caption = oneLine(firstLine(p.caption)).replace(/(?:\s*#[\p{L}\p{N}_]+)+\s*$/u, "");
  return capital(oneLine(p.ideaTitle ?? "") || (structured(p.brief) ? briefTitle(p.brief) : "") || caption || briefTitle(p.brief));
}

/**
 * Round 4: the name for a card — like `namedPostTitle`, but a free request typed by the person is never a name (it was shown raw,
 * lowercase, with its typos). Empty when the post has only such a request: the caller puts the format and the day.
 */
export function cardPostTitle(p: { ideaTitle?: string | null; brief?: string | null; caption?: string | null }): string {
  const caption = oneLine(firstLine(p.caption)).replace(/(?:\s*#[\p{L}\p{N}_]+)+\s*$/u, "");
  return capital(oneLine(p.ideaTitle ?? "") || (structured(p.brief) ? briefTitle(p.brief) : "") || caption);
}

/** Clipped to `max` characters with «…». */
export const clipName = (s: string, max = 70) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
