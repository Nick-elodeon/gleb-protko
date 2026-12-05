/**
 * «Лента Threads»: pure rules of the weekly rhythm and of one post (no I/O, no framework imports).
 * Ported from Social Assist `src/lib/threads-plan.ts` (research docs/research/THREADS-PLAYBOOK.md); semantics are kept 1:1 so
 * the idea engine and the Threads studio use the same checks.
 */

export const THREADS_MAX_BYTES = 500;
export const THREADS_TARGET_CHARS = 280;

export const threadsPostKinds = ["question", "tip", "opinion", "poll", "story", "photo", "light"] as const;
export type ThreadsPostKind = (typeof threadsPostKinds)[number];
export const threadsLanguages = ["ru", "lv", "en"] as const;
export type ThreadsLanguage = (typeof threadsLanguages)[number];

export type ThreadsSlot = { key: string; day: number; time: string; kind: ThreadsPostKind };

/**
 * Weekly rhythm from the playbook: 1–2 original posts on weekdays (morning text, midday photo, afternoon poll/question),
 * one light post on Saturday, none on Sunday. 11 posts a week, ≥2 h apart, never 23:00–06:00. day: 0 = Monday.
 */
export const THREADS_WEEK: readonly ThreadsSlot[] = Object.freeze([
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

export const threadsKindLabel: Record<ThreadsPostKind, string> = {
  question: "Вопрос-выбор", tip: "Совет / ошибка", opinion: "Мнение", poll: "Опрос", story: "История клиента", photo: "Фото + текст", light: "Лёгкий пост",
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

export type ThreadsRuleProblem = "TOO_LONG" | "HAS_LINK" | "HAS_HASHTAG" | "ENGAGEMENT_BAIT" | "POLL_OPTIONS" | "PHOTO_BRIEF";

/** The generator rules a post must pass before it is saved (playbook «Правила генератора» 1–4, 7). */
export function threadsRuleProblems(post: { text: string; kind: ThreadsPostKind; pollOptions?: string[] | null; photoBrief?: string | null }): ThreadsRuleProblem[] {
  const problems: ThreadsRuleProblem[] = [];
  if (utf8Bytes(post.text) > THREADS_MAX_BYTES) problems.push("TOO_LONG");
  if (URL_PATTERN.test(post.text)) problems.push("HAS_LINK");
  if (/(^|\s)#[\p{L}\p{N}_]/u.test(post.text)) problems.push("HAS_HASHTAG");
  if (BAIT_PATTERN.test(post.text)) problems.push("ENGAGEMENT_BAIT");
  if (post.kind === "poll" && !(post.pollOptions && post.pollOptions.length >= 2)) problems.push("POLL_OPTIONS");
  if (post.kind === "photo" && !post.photoBrief) problems.push("PHOTO_BRIEF");
  return problems;
}

export const threadsProblemText: Record<ThreadsRuleProblem, string> = {
  TOO_LONG: "Длиннее 500 байт — Threads не примет",
  HAS_LINK: "Ссылка в основном посте режет охват — перенесите в ответ",
  HAS_HASHTAG: "Хэштеги в тексте не нужны — у поста один тег темы",
  ENGAGEMENT_BAIT: "Похоже на «накрутку» (лайк/репост/подпишись) — Meta понижает такие посты",
  POLL_OPTIONS: "У опроса нужно 2–4 варианта",
  PHOTO_BRIEF: "Опишите, какое реальное фото приложить",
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
