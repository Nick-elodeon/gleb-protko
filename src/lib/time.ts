/** Client-safe date helpers, always in the business time zone. */
export const TZ = "Europe/Riga";

export function ago(d: Date | string | null | undefined, now = new Date()) {
  if (!d) return "";
  const t = new Date(d).getTime();
  const s = Math.round((now.getTime() - t) / 1000);
  if (s < 60) return "сейчас";
  if (s < 3600) return `${Math.floor(s / 60)} мин`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч`;
  const days = Math.floor(s / 86400);
  if (days < 7) return `${days} дн`;
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "short" }).format(new Date(d));
}

export function hm(d: Date | string) {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(d));
}

export function dm(d: Date | string, withTime = false) {
  return new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "short", ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}) }).format(new Date(d));
}

export function ymd(d: Date) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(d);
}

/** Minutes until a deadline; negative when overdue. */
export function minutesLeft(d: Date | string | null | undefined, now = new Date()) {
  if (!d) return null;
  return Math.round((new Date(d).getTime() - now.getTime()) / 60000);
}
