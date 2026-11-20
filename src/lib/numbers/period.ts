/**
 * The ONE resolver of periods (03-spec §5.1). Pure: no clock, no database; `today` is a Riga calendar day (YYYY-MM-DD).
 * Ads and leads end YESTERDAY by default (today's cabinet data is incomplete); money ends TODAY (payments are real time).
 * Every range carries a label with exact dates («06.11–19.11») that goes under a number.
 */
import { fromZonedTime } from "date-fns-tz";
import { TZ } from "../time";

export const PRESETS = ["7d", "14d", "30d", "mtd", "prev_month"] as const;
export type Preset = (typeof PRESETS)[number];
/** What the period ends with: `yesterday` for ads and leads, `today` for money. */
export type Through = "yesterday" | "today";
export type NumRange = { from: string; to: string; days: number; label: string; preset: Preset; through: Through };

export const dayShift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/** `2026-11-06` -> `06.11` */
export const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;

/** `06.11–19.11`, one day `19.11`; across a year boundary the years are written. */
export function rangeLabel(from: string, to: string): string {
  if (from === to) return dm(to);
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${dm(from)}.${from.slice(0, 4)}–${dm(to)}.${to.slice(0, 4)}`;
  return `${dm(from)}–${dm(to)}`;
}

export const defaultThrough = (kind: "ads" | "money"): Through => (kind === "ads" ? "yesterday" : "today");

export function resolveRange(preset: Preset, today: string, through: Through = "yesterday"): NumRange {
  if (preset === "prev_month") {
    const first = `${today.slice(0, 7)}-01`;
    const to = dayShift(first, -1);
    const from = `${to.slice(0, 7)}-01`;
    return { from, to, days: daysBetween(from, to), label: rangeLabel(from, to), preset, through: "today" };
  }
  const to = through === "yesterday" ? dayShift(today, -1) : today;
  let from: string;
  if (preset === "mtd") {
    const first = `${today.slice(0, 7)}-01`;
    from = first > to ? to : first; // the 1st of a month with «по вчера»: one (the previous) day is shown, never an empty or inverted range
  } else from = dayShift(to, -(parseInt(preset, 10) - 1));
  return { from, to, days: daysBetween(from, to), label: rangeLabel(from, to), preset, through };
}

/** The same length right before the range (for «к прошлому периоду»). */
export function prevRange(r: NumRange): NumRange {
  const to = dayShift(r.from, -1), from = dayShift(to, -(r.days - 1));
  return { ...r, from, to, label: rangeLabel(from, to) };
}

/** Riga calendar days -> instants `[from, to)` for timestamp columns (DST safe). */
export function rangeBounds(r: Pick<NumRange, "from" | "to">): { from: Date; to: Date } {
  return { from: fromZonedTime(`${r.from}T00:00:00`, TZ), to: fromZonedTime(`${dayShift(r.to, 1)}T00:00:00`, TZ) };
}

/** A calendar month `YYYY-MM` as a range: the current month ends TODAY (money) or yesterday (ads), a past month is whole. */
export function monthRange(month: string, today: string, through: Through = "today"): NumRange {
  const from = `${month}-01`;
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const cap = through === "today" ? today : dayShift(today, -1);
  const to = last < cap ? last : cap < from ? from : cap;
  return { from, to, days: daysBetween(from, to), label: rangeLabel(from, to), preset: "mtd", through };
}
