/**
 * Grouping lists of materials by day (Riga time) with month breaks: «Сегодня», «Вчера», «28 ноября, пт»; months as «Ноябрь 2026».
 * Pure, used on the server and in the browser.
 */
const TZ = "Europe/Riga";
const MONTHS = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const DOW = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];

/** YYYY-MM-DD of the moment in Riga. */
export function dayKey(d: Date | string): string {
  const x = typeof d === "string" ? new Date(d) : d;
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(x);
}
export const monthKey = (day: string) => day.slice(0, 7);

export function monthLabel(month: string, now = new Date()): string {
  const [y, m] = month.split("-").map(Number);
  return y === Number(dayKey(now).slice(0, 4)) ? MONTHS[m - 1] : `${MONTHS[m - 1]} ${y}`;
}

export function dayLabel(day: string, now = new Date()): string {
  const today = dayKey(now);
  const yd = new Date(`${today}T12:00:00Z`); yd.setUTCDate(yd.getUTCDate() - 1);
  if (day === today) return "Сегодня";
  if (day === yd.toISOString().slice(0, 10)) return "Вчера";
  const tm = new Date(`${today}T12:00:00Z`); tm.setUTCDate(tm.getUTCDate() + 1);
  if (day === tm.toISOString().slice(0, 10)) return "Завтра";
  const [y, m, d] = day.split("-").map(Number);
  const dow = DOW[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()];
  return `${d} ${MONTHS_GEN[m - 1]}${y !== Number(today.slice(0, 4)) ? ` ${y}` : ""}, ${dow}`;
}

export type DayGroup<T> = { day: string; month: string; newMonth: boolean; items: T[] };

/** Consecutive groups in the list's own order (the list is already sorted by that date). */
export function groupByDay<T>(items: T[], at: (x: T) => string | Date | null | undefined): DayGroup<T>[] {
  const out: DayGroup<T>[] = [];
  for (const it of items) {
    const v = at(it);
    const day = v ? dayKey(v) : "0000-00-00";
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(it);
    else out.push({ day, month: monthKey(day), newMonth: !last || last.month !== monthKey(day), items: [it] });
  }
  return out;
}

/** «2026-11» → [from, to] days for a month filter. */
export function monthRange(month: string): { from: string; to: string } | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}
