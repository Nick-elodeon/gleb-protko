/**
 * Round 3 (14.12): «Ждут меня» showed raw moments («до 2026-12-03T07:05:22.966Z»): texts stored with an ISO time. Every title and line
 * of the feed goes through here: an ISO moment becomes «3 дек, 09:05» (Riga). Pure.
 */
import { intlLocale } from "@/i18n";

const TZ = "Europe/Riga";
const ISO = /\b(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?/g;

/** One moment as «3 дек, 09:05» (the year only when it is not this year). */
export function humanMoment(d: Date, now = new Date(), locale = intlLocale()): string {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: TZ, ...o }).format(d);
  const month = part({ month: "short" }).replace(/\.$/u, "");
  const year = part({ year: "numeric" }) !== new Intl.DateTimeFormat(locale, { timeZone: TZ, year: "numeric" }).format(now) ? ` ${part({ year: "numeric" })}` : "";
  return `${part({ day: "numeric" })} ${month}${year}, ${part({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
}

/** Every ISO moment in the text in human words; a moment without a zone is Riga wall clock as written. */
export function humanizeIsoText(text: string, now = new Date(), locale = intlLocale()): string {
  if (!text || !text.includes("T")) return text;
  return text.replace(ISO, (all, date: string, time: string, zone: string | undefined) => {
    if (!zone) {
      const [y, m, d] = date.split("-").map(Number);
      const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(y!, m! - 1, d!, 12))).replace(/\.$/u, "");
      return `${d} ${month}, ${time}`;
    }
    const at = new Date(all);
    return Number.isNaN(at.getTime()) ? all : humanMoment(at, now, locale);
  });
}
