/**
 * Рабочие часы бизнеса (Рига) и время первого ответа. Чистые функции: без базы.
 *
 * Таймер первого ответа считает только рабочее время: сообщение в 21:00 пятницы у HomeStory (пн–пт 9–18, сб 10–14) с
 * напоминанием через 15 минут ждёт до субботы 10:15. Ночью и в выходной таймер стоит и начинается в момент открытия.
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import type { WeekHours } from "../db/schema";
import { TZ } from "../time";

const MIN = 60_000;
export const DAY_KEYS = ["1", "2", "3", "4", "5", "6", "7"] as const;
export type DayKey = (typeof DAY_KEYS)[number];

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const toMin = (s: string) => { const m = HHMM.exec(s); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };

/** Интервал дня, если он задан правильно («с» раньше «до»); иначе выходной. */
export function dayInterval(h: WeekHours, day: DayKey): { from: string; to: string } | null {
  const v = h[day];
  if (!v || !HHMM.test(v.from) || !HHMM.test(v.to) || toMin(v.from) >= toMin(v.to)) return null;
  return v;
}

/** Есть ли хоть один рабочий день (иначе часы не ограничивают ничего). */
export const hasHours = (h: WeekHours) => DAY_KEYS.some((d) => dayInterval(h, d));

const rigaDate = (d: Date) => formatInTimeZone(d, TZ, "yyyy-MM-dd");
const rigaDay = (d: Date) => formatInTimeZone(d, TZ, "i") as DayKey;
const at = (date: string, hhmm: string) => fromZonedTime(`${date}T${hhmm}:00`, TZ);
function nextDate(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
const weekdayOf = (date: string): DayKey => String(((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1) as DayKey;

/** Открыт ли бизнес в момент `t`. Без часов — всегда открыт. */
export function isOpenAt(t: Date, h: WeekHours): boolean {
  if (!hasHours(h)) return true;
  const iv = dayInterval(h, rigaDay(t));
  if (!iv) return false;
  const date = rigaDate(t);
  return t >= at(date, iv.from) && t < at(date, iv.to);
}

/**
 * Момент, когда пройдёт `minutes` рабочих минут от `start`. `minutes = 0` — ближайшее открытие (или `start`, если открыто).
 * Без рабочих часов — просто `start + minutes`.
 */
export function addWorkingMinutes(start: Date, minutes: number, h: WeekHours): Date {
  if (!hasHours(h)) return new Date(start.getTime() + minutes * MIN);
  let left = Math.max(0, minutes) * MIN;
  let cur = start;
  let date = rigaDate(start);
  for (let i = 0; i < 400; i++) {
    const iv = dayInterval(h, weekdayOf(date));
    if (iv) {
      const open = at(date, iv.from), close = at(date, iv.to);
      if (cur < close) {
        const s = cur > open ? cur : open;
        const avail = close.getTime() - s.getTime();
        if (left <= avail) return new Date(s.getTime() + left);
        left -= avail;
      }
    }
    date = nextDate(date);
    cur = at(date, "00:00");
  }
  return new Date(start.getTime() + minutes * MIN);
}

/** Ближайшее открытие начиная с `t` (сам `t`, если сейчас открыто). */
export const nextOpening = (t: Date, h: WeekHours): Date => addWorkingMinutes(t, 0, h);

/** Сколько рабочих минут между `a` и `b` (0, если b ≤ a). Без часов — просто минуты. */
export function workingMinutesBetween(a: Date, b: Date, h: WeekHours): number {
  if (b <= a) return 0;
  if (!hasHours(h)) return Math.round((b.getTime() - a.getTime()) / MIN);
  let ms = 0;
  let date = rigaDate(a);
  const last = rigaDate(b);
  for (let i = 0; i < 400; i++) {
    const iv = dayInterval(h, weekdayOf(date));
    if (iv) {
      const s = Math.max(at(date, iv.from).getTime(), a.getTime()), e = Math.min(at(date, iv.to).getTime(), b.getTime());
      if (e > s) ms += e - s;
    }
    if (date === last) break;
    date = nextDate(date);
  }
  return Math.round(ms / MIN);
}

/**
 * Ключ закрытого периода (ночь, выходной) для автоответа «раз за ночь»: все сообщения одной ночи ждут одно и то же открытие.
 * null — сейчас открыто (автоответ не нужен).
 */
export function closedPeriodKey(t: Date, h: WeekHours): string | null {
  if (isOpenAt(t, h)) return null;
  return nextOpening(t, h).toISOString();
}

/** «до 18:00» — когда сегодня закрывается бизнес / смена (null — сегодня выходной или уже закрыто). */
export function closesAt(t: Date, h: WeekHours): string | null {
  const iv = dayInterval(h, rigaDay(t));
  if (!iv || !isOpenAt(t, h)) return null;
  return iv.to;
}
