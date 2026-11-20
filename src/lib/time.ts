import { t as tl, intlLocale } from "@/i18n";
import { fromZonedTime, formatInTimeZone } from "date-fns-tz";

/** Client-safe date helpers, always in the business time zone. */
export const TZ = "Europe/Riga";

export function ago(d: Date | string | null | undefined, now = new Date()) {
  if (!d) return "";
  const t = new Date(d).getTime();
  const s = Math.round((now.getTime() - t) / 1000);
  if (s < 60) return tl("common.time.seychas");
  if (s < 3600) return tl("common.time.min", { s: Math.floor(s / 60) });
  if (s < 86400) return tl("common.time.ch", { s: Math.floor(s / 3600) });
  const days = Math.floor(s / 86400);
  if (days < 7) return tl("common.time.dn", { days });
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, day: "numeric", month: "short" }).format(new Date(d));
}

export function hm(d: Date | string) {
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(d));
}

export function dm(d: Date | string, withTime = false) {
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, day: "numeric", month: "short", ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}) }).format(new Date(d));
}

export function ymd(d: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(d);
}

/** Minutes until a deadline; negative when overdue. */
export function minutesLeft(d: Date | string | null | undefined, now = new Date()) {
  if (!d) return null;
  return Math.round((new Date(d).getTime() - now.getTime()) / 60000);
}

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

/**
 * Parse a wall-clock value typed in a `datetime-local` / date input ("2026-11-20T14:00" or "2026-11-20") as Riga time,
 * regardless of the time zone of the device. A value that already carries an offset or "Z" is an exact instant and is
 * returned as is. Throws on garbage so that a bad value can never silently become "now".
 */
export function parseRigaLocal(value: string): Date {
  const v = value.trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(v) && /T/.test(v)) {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new RangeError(tl("common.time.nevernayaData", { value }));
    return d;
  }
  const m = LOCAL_RE.exec(v);
  if (!m) throw new RangeError(tl("common.time.nevernayaData", { value }));
  const [, y, mo, d, h = "00", mi = "00", sec = "00"] = m;
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31 || Number(h) > 23 || Number(mi) > 59) throw new RangeError(tl("common.time.nevernayaData", { value }));
  const probe = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (probe.getUTCMonth() !== Number(mo) - 1) throw new RangeError(tl("common.time.nevernayaData", { value })); // 31 Feb etc.
  const out = fromZonedTime(`${y}-${mo}-${d}T${h}:${mi}:${sec}`, TZ);
  if (Number.isNaN(out.getTime())) throw new RangeError(tl("common.time.nevernayaData", { value }));
  return out;
}

/** Add calendar days in Riga (the local clock time is kept across DST changes; not `+ n * 86400000`). */
export function addRigaDays(d: Date, days: number): Date {
  const [y, mo, da, h, mi, s, ms] = formatInTimeZone(d, TZ, "yyyy-MM-dd-HH-mm-ss-SSS").split("-").map(Number);
  const shifted = new Date(Date.UTC(y, mo - 1, da + days, h, mi, s, ms));
  const p = (n: number, l = 2) => String(n).padStart(l, "0");
  const local = `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}T${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}:${p(shifted.getUTCSeconds())}.${p(shifted.getUTCMilliseconds(), 3)}`;
  return fromZonedTime(local, TZ);
}

export type SendingWindow = { fromHour: number; toHour: number };
export const DEFAULT_SENDING_WINDOW: SendingWindow = { fromHour: 9, toHour: 20 };

/** The same instant if it falls in the sending window (Riga, [from, to)), otherwise the next window start (09:00 by default). */
export function nextSendingTime(from: Date = new Date(), win: SendingWindow = DEFAULT_SENDING_WINDOW): Date {
  const day = ymd(from);
  const hour = Number(formatInTimeZone(from, TZ, "H"));
  if (hour >= win.fromHour && hour < win.toHour) return from;
  const start = (dayStr: string) => fromZonedTime(`${dayStr}T${String(win.fromHour).padStart(2, "0")}:00:00`, TZ);
  if (hour < win.fromHour) return start(day);
  return start(ymd(addRigaDays(from, 1)));
}

/**
 * «Отложить на завтра»: the same time tomorrow (Riga) if it falls in the sending window, otherwise tomorrow at the window start
 * (so an evening postponement lands at 09:00 tomorrow, not at 22:00 or the day after).
 */
export function tomorrowInWindow(from: Date = new Date(), win: SendingWindow = DEFAULT_SENDING_WINDOW): Date {
  const t = addRigaDays(from, 1);
  const hour = Number(formatInTimeZone(t, TZ, "H"));
  if (hour >= win.fromHour && hour < win.toHour) return t;
  return fromZonedTime(`${ymd(t)}T${String(win.fromHour).padStart(2, "0")}:00:00`, TZ);
}
