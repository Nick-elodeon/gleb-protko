/**
 * Repeats of a post («Повторять» / «Несколько дат», stage 2 of the Content redesign). Pure functions, no I/O: the browser shows the same dates
 * the server makes. A series is a list of local days + one wall-clock time in the business zone (Europe/Riga); every day becomes its own post.
 *
 * Rules: every day (interval 1–2), Monday–Friday, every week (interval 1–2) on chosen weekdays; always with an end day (inclusive).
 * Explicit days («Несколько дат») may carry their own time. Removed days (exdates) are skipped. At most 200 posts and 6 months.
 * DST: a wall time that does not exist (the spring gap) moves forward by the gap, an ambiguous one (autumn) takes the first moment (RFC 5545).
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

export const SERIES_TZ = "Europe/Riga";
export const SERIES_MAX_POSTS = 200;
/** «До» at most this many days after the first day (≈ 6 months). */
export const SERIES_MAX_DAYS = 183;
/** Posts of a series exist this far ahead; a daily job makes the next ones. */
export const SERIES_WINDOW_DAYS = 60;

export type SeriesFreq = "weekly" | "daily" | "weekdays";
/** ISO weekday: 1 = Monday … 7 = Sunday. */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type SeriesRule = { freq: SeriesFreq; interval: number; byWeekday: number[]; time: string; startDate: string; untilDate: string };
export type SeriesSpec =
  | { mode: "rule"; rule: SeriesRule; exdates?: string[] }
  | { mode: "dates"; dates: string[]; time: string; times?: Record<string, string>; exdates?: string[] };
export type Occurrence = { date: string; time: string };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isYmd = (value: unknown): value is string => typeof value === "string" && YMD.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
export const isHm = (value: unknown): value is string => typeof value === "string" && HM.test(value);

export function addDaysYmd(ymd: string, n: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const daysBetweenYmd = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
/** ISO weekday of a local day. */
export function isoWeekday(ymd: string): IsoWeekday {
  const d = new Date(`${ymd}T12:00:00Z`).getUTCDay();
  return (d === 0 ? 7 : d) as IsoWeekday;
}
const mondayOf = (ymd: string) => addDaysYmd(ymd, 1 - isoWeekday(ymd));

/** The moment of a wall-clock time on a local day in `zone`, DST-safe (gap → forward by the gap, overlap → the first moment). */
export function wallToInstant(date: string, time: string, zone = SERIES_TZ): Date {
  const local = `${date}T${time}:00`;
  const want = `${date} ${time}`;
  const shown = (d: Date) => formatInTimeZone(d, zone, "yyyy-MM-dd HH:mm");
  const guess = fromZonedTime(local, zone);
  // autumn: the same wall time an hour earlier is the first of the two moments
  const earlier = new Date(guess.getTime() - 3_600_000);
  if (shown(earlier) === want) return earlier;
  if (shown(guess) === want) return guess;
  // spring gap: the wall time does not exist; the clock is moved forward by the gap (03:30 → 04:30)
  for (const step of [3_600_000, 2 * 3_600_000]) { const later = new Date(guess.getTime() + step); if (formatInTimeZone(later, zone, "yyyy-MM-dd") === date) return later; }
  return guess;
}
/** Local day and time of a moment in `zone`. */
export function instantToWall(at: Date, zone = SERIES_TZ): Occurrence {
  return { date: formatInTimeZone(at, zone, "yyyy-MM-dd"), time: formatInTimeZone(at, zone, "HH:mm") };
}

export type SeriesProblem = "noDates" | "badDate" | "badTime" | "untilBeforeStart" | "tooLong" | "tooMany" | "noWeekdays" | "badInterval";

/** Every day of the rule, from the first day to «до» inclusive, before removed days. Stops after `cap` days. */
function ruleDays(rule: SeriesRule, cap: number): string[] {
  const out: string[] = [];
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  const weekdays = new Set(rule.byWeekday);
  const firstMonday = mondayOf(rule.startDate);
  for (let day = rule.startDate; day <= rule.untilDate && out.length < cap; day = addDaysYmd(day, 1)) {
    const wd = isoWeekday(day);
    if (rule.freq === "daily") { if (daysBetweenYmd(rule.startDate, day) % interval === 0) out.push(day); continue; }
    if (rule.freq === "weekdays") { if (wd <= 5) out.push(day); continue; }
    const week = Math.floor(daysBetweenYmd(firstMonday, day) / 7);
    if (week % interval === 0 && weekdays.has(wd)) out.push(day);
  }
  return out;
}

/** What is wrong with a series, before any date is made; null = fine. */
export function seriesProblem(spec: SeriesSpec): SeriesProblem | null {
  if (spec.mode === "dates") {
    if (!spec.dates.length) return "noDates";
    if (spec.dates.some((d) => !isYmd(d))) return "badDate";
    if (!isHm(spec.time) || Object.values(spec.times ?? {}).some((x) => !isHm(x))) return "badTime";
    const sorted = [...spec.dates].sort();
    if (daysBetweenYmd(sorted[0], sorted[sorted.length - 1]) > SERIES_MAX_DAYS) return "tooLong";
    if (new Set(spec.dates).size > SERIES_MAX_POSTS) return "tooMany";
    return null;
  }
  const r = spec.rule;
  if (!isYmd(r.startDate) || !isYmd(r.untilDate)) return "badDate";
  if (!isHm(r.time)) return "badTime";
  if (r.untilDate < r.startDate) return "untilBeforeStart";
  if (daysBetweenYmd(r.startDate, r.untilDate) > SERIES_MAX_DAYS) return "tooLong";
  if (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > 2) return "badInterval";
  if (r.freq === "weekly" && (!r.byWeekday.length || r.byWeekday.some((d) => !Number.isInteger(d) || d < 1 || d > 7))) return "noWeekdays";
  if (ruleDays(r, SERIES_MAX_POSTS + 1).filter((d) => !(spec.exdates ?? []).includes(d)).length > SERIES_MAX_POSTS) return "tooMany";
  return null;
}

/** Every occurrence (local day + time), sorted, without the removed days. Throws nothing: a wrong spec gives what it can (check `seriesProblem`). */
export function expandSeries(spec: SeriesSpec): Occurrence[] {
  const skip = new Set(spec.exdates ?? []);
  if (spec.mode === "dates") {
    return [...new Set(spec.dates.filter(isYmd))].filter((d) => !skip.has(d)).sort().slice(0, SERIES_MAX_POSTS)
      .map((date) => ({ date, time: spec.times?.[date] && isHm(spec.times[date]) ? spec.times[date] : spec.time }));
  }
  if (!isYmd(spec.rule.startDate) || !isYmd(spec.rule.untilDate)) return [];
  const until = spec.rule.untilDate > addDaysYmd(spec.rule.startDate, SERIES_MAX_DAYS) ? addDaysYmd(spec.rule.startDate, SERIES_MAX_DAYS) : spec.rule.untilDate;
  return ruleDays({ ...spec.rule, untilDate: until }, SERIES_MAX_POSTS + skip.size).filter((d) => !skip.has(d)).slice(0, SERIES_MAX_POSTS)
    .map((date) => ({ date, time: spec.rule.time }));
}

/** The occurrences as moments in the zone. */
export const occurrenceMoments = (spec: SeriesSpec, zone = SERIES_TZ) => expandSeries(spec).map((o) => ({ ...o, at: wallToInstant(o.date, o.time, zone) }));

/** Default «Повторять» for a first moment: every week on its weekday, at its time, until four weeks later. */
export function defaultRule(first: Date, zone = SERIES_TZ): SeriesRule {
  const { date, time } = instantToWall(first, zone);
  return { freq: "weekly", interval: 1, byWeekday: [isoWeekday(date)], time, startDate: date, untilDate: addDaysYmd(date, 28) };
}
