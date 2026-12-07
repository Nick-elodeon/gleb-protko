/**
 * «Лента Threads»: pure rules of the weekly rhythm and of one post (no I/O, no framework imports).
 * Ported from Social Assist `src/lib/threads-plan.ts` (research docs/research/THREADS-PLAYBOOK.md); semantics are kept 1:1 so
 * the idea engine and the Threads studio use the same checks.
 */

import { claimHit } from "./health-claims";
import { cyrillicWords } from "./language-guard";

/**
 * Threads limit: 500 characters; only emoji count by their UTF-8 bytes (experts 06.12, К-1). Kept under the old name for callers:
 * the number is characters now, not bytes (a Cyrillic / Latvian post of 270 characters used to fail as «≈520 bytes»).
 */
export const THREADS_MAX_CHARS = 500;
export const THREADS_MAX_BYTES = THREADS_MAX_CHARS;
export const THREADS_TARGET_CHARS = 280;

/** Length as Threads counts it: Unicode characters, an emoji = its UTF-8 bytes. */
/**
 * Social Assist `threadsChars`: characters as typed (letters with diacritics, Cyrillic and punctuation are 1 each); an emoji counts by its
 * UTF-8 size, its parts too (variation selector, joiner, keycap mark), so the figure never understates what Threads counts for it.
 */
const PICTO = /\p{Extended_Pictographic}/u;
const utf8 = new TextEncoder();
export function threadsLength(text: string): number {
  let total = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    const heavy = code > 0xffff || code === 0x200d || code === 0x20e3 || code === 0xfe0f || (code >= 0x2190 && PICTO.test(char));
    total += heavy ? utf8.encode(char).length : 1;
  }
  return total;
}

export const threadsPostKinds = ["question", "tip", "opinion", "poll", "story", "photo", "light"] as const;
export type ThreadsPostKind = (typeof threadsPostKinds)[number];
export const threadsLanguages = ["ru", "lv", "en"] as const;
export type ThreadsLanguage = (typeof threadsLanguages)[number];

export type ThreadsSlot = { key: string; day: number; time: string; kind: ThreadsPostKind };

/**
 * Weekly rhythm (experts 06.12, М-2): 5 posts by default — Mon question, Tue tip, Wed opinion, Thu photo, Fri poll; the author's replies
 * are the growth driver. A brand can set its own rhythm (setting `content.threads_week`, any slots of THREADS_WEEK_FULL or new keys).
 * day: 0 = Monday.
 */
export const THREADS_WEEK: readonly ThreadsSlot[] = Object.freeze([
  { key: "mon-am", day: 0, time: "09:00", kind: "question" },
  { key: "tue-am", day: 1, time: "09:00", kind: "tip" },
  { key: "wed-am", day: 2, time: "09:00", kind: "opinion" },
  { key: "thu-noon", day: 3, time: "12:00", kind: "photo" },
  { key: "fri-pm", day: 4, time: "15:30", kind: "poll" },
] as ThreadsSlot[]);

/** The playbook's maximum (11 posts: 1–2 a weekday, a light one on Saturday). Old rows keep their keys from here. */
export const THREADS_WEEK_FULL: readonly ThreadsSlot[] = Object.freeze([
  { key: "mon-am", day: 0, time: "09:00", kind: "question" },
  { key: "mon-noon", day: 0, time: "12:00", kind: "photo" },
  { key: "tue-am", day: 1, time: "09:00", kind: "tip" },
  { key: "tue-noon", day: 1, time: "12:00", kind: "photo" },
  { key: "wed-am", day: 2, time: "09:00", kind: "opinion" },
  { key: "wed-pm", day: 2, time: "15:30", kind: "poll" },
  { key: "thu-am", day: 3, time: "09:00", kind: "story" },
  { key: "thu-noon", day: 3, time: "12:00", kind: "photo" },
  { key: "fri-am", day: 4, time: "09:00", kind: "photo" },
  { key: "fri-pm", day: 4, time: "15:30", kind: "question" },
  { key: "sat-am", day: 5, time: "11:00", kind: "light" },
] as ThreadsSlot[]);

/** The rhythm of a brand: its own valid slots (setting), else the 5-slot default. Never more than 3 a day, never 23:00–06:00. */
export function threadsWeekOf(custom: unknown): ThreadsSlot[] {
  const list = Array.isArray(custom) ? custom : [];
  const ok = list.filter((x): x is ThreadsSlot => !!x && typeof x === "object" && typeof (x as ThreadsSlot).key === "string" && /^[a-z0-9-]{2,20}$/.test((x as ThreadsSlot).key)
    && Number.isInteger((x as ThreadsSlot).day) && (x as ThreadsSlot).day >= 0 && (x as ThreadsSlot).day <= 6
    && /^(0[6-9]|1\d|2[0-2]):[0-5]\d$/.test(String((x as ThreadsSlot).time)) && (threadsPostKinds as readonly string[]).includes((x as ThreadsSlot).kind));
  const perDay = new Map<number, number>();
  const out = ok.filter((x, i) => ok.findIndex((y) => y.key === x.key) === i && (perDay.set(x.day, (perDay.get(x.day) ?? 0) + 1).get(x.day)! <= 3));
  return out.length ? out.sort((a, b) => a.day - b.day || a.time.localeCompare(b.time)) : [...THREADS_WEEK];
}
/** A slot by key: the brand's rhythm first, then the full playbook list (rows written under the old 11-slot rhythm). */
export const threadsSlotByKey = (key: string | null | undefined, week: readonly ThreadsSlot[] = THREADS_WEEK) =>
  key ? week.find((x) => x.key === key) ?? THREADS_WEEK_FULL.find((x) => x.key === key) ?? null : null;

export const threadsKindLabel: Record<ThreadsPostKind, string> = {
  question: "Вопрос-выбор", tip: "Совет / ошибка", opinion: "Мнение", poll: "Опрос", story: "История места / команды", photo: "Фото + текст", light: "Лёгкий пост",
};

const URL_PATTERN = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(lv|com|ru|eu|net|org|shop|store)\b)/i;
/** Engagement bait Meta demotes: asks to like/share/tag/follow/comment a token, giveaways. A real question is fine. */
const BAIT_PATTERN = /(лайк|репост|расшар|подпиш|отметь(те)? друг|тегни|пишите\s*\+|напиши(те)?\s*\+|ставь(те)?\s*\+|розыгрыш|giveaway|like\s+(this|if)|share\s+(this|if)|tag\s+a\s+friend|follow\s+(us|me)|patīk|dalies|atzīmē draugu|izloze)/i;

export const utf8Bytes = (text: string) => new TextEncoder().encode(text).length;

/** Topic tag: 1–50 characters, no «.», «&» or «#». */
export const isValidTopicTag = (tag: string) => {
  const t = tag.trim();
  return t.length >= 1 && t.length <= 50 && !/[.&#]/.test(t);
};

export type ThreadsRuleProblem = "TOO_LONG" | "HAS_LINK" | "HAS_HASHTAG" | "ENGAGEMENT_BAIT" | "POLL_OPTIONS" | "PHOTO_BRIEF" | "BRAND_CLAIM" | "LANG_LEAK";

/** The generator rules a post must pass before it is saved (playbook «Правила генератора» 1–4, 7). */
export function threadsRuleProblems(post: { text: string; kind: ThreadsPostKind; pollOptions?: string[] | null; photoBrief?: string | null; hook?: string | null; language?: ThreadsLanguage | null }, business?: string | null): ThreadsRuleProblem[] {
  const problems: ThreadsRuleProblem[] = [];
  if (threadsLength(post.text) > THREADS_MAX_CHARS) problems.push("TOO_LONG");
  // Polar health / pressure, HomeStory «любое пятно» (content/health-claims.ts): the same rule as every other text path
  if (business && claimHit(business, `${post.text} ${(post.pollOptions ?? []).join(" ")}`)) problems.push("BRAND_CLAIM");
  if (URL_PATTERN.test(post.text)) problems.push("HAS_LINK");
  if (/(^|\s)#[\p{L}\p{N}_]/u.test(post.text)) problems.push("HAS_HASHTAG");
  if (BAIT_PATTERN.test(post.text)) problems.push("ENGAGEMENT_BAIT");
  // owner rule: no Russian word in a Latvian / English text (content/language-guard.ts)
  if (post.language && cyrillicWords(post.language, [post.text, post.hook, ...(post.pollOptions ?? [])]).length) problems.push("LANG_LEAK");
  if (post.kind === "poll" && !(post.pollOptions && post.pollOptions.length >= 2)) problems.push("POLL_OPTIONS");
  if (post.kind === "photo" && !post.photoBrief) problems.push("PHOTO_BRIEF");
  return problems;
}

export const threadsProblemText: Record<ThreadsRuleProblem, string> = {
  TOO_LONG: "Длиннее 500 знаков (эмодзи считаются по байтам) — Threads не примет",
  HAS_LINK: "Ссылка в основном посте режет охват — перенесите в ответ",
  HAS_HASHTAG: "Хэштеги в тексте не нужны — у поста один тег темы",
  ENGAGEMENT_BAIT: "Похоже на «накрутку» (лайк/репост/подпишись) — Meta понижает такие посты",
  POLL_OPTIONS: "У опроса нужно 2–4 варианта",
  PHOTO_BRIEF: "Опишите, какое реальное фото приложить",
  BRAND_CLAIM: "Обещание, которое бренд не даёт (Polar: здоровье, тело, давление; HomeStory: «любое пятно»)",
  LANG_LEAK: "В тексте не на русском остались русские слова — перепишите их на языке поста",
};

/** Monday (YYYY-MM-DD) of the week containing `date`, in UTC calendar terms. */
export function mondayOf(date: Date): string {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const offset = (day.getUTCDay() + 6) % 7;
  day.setUTCDate(day.getUTCDate() - offset);
  return day.toISOString().slice(0, 10);
}

export function isMonday(isoDate: string) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.getUTCDay() === 1 && date.toISOString().slice(0, 10) === isoDate;
}

/** Offset (minutes) of `timeZone` from UTC at the given instant. */
function zoneOffsetMinutes(instant: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(instant).filter((part) => part.type !== "literal").map((part) => [part.type, Number(part.value)]));
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/** The UTC instant of a local wall-clock time `HH:MM` on weekStart + slot.day in `timeZone`. */
export function slotInstant(weekStart: string, slot: Pick<ThreadsSlot, "day" | "time">, timeZone = "Europe/Riga"): Date {
  const [hour, minute] = slot.time.split(":").map(Number);
  const base = new Date(`${weekStart}T00:00:00Z`);
  const wall = Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), base.getUTCDate() + slot.day, hour, minute);
  let guess = new Date(wall - zoneOffsetMinutes(new Date(wall), timeZone) * 60_000);
  guess = new Date(wall - zoneOffsetMinutes(guess, timeZone) * 60_000);
  return guess;
}
