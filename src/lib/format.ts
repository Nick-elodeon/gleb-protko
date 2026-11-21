import { formatInTimeZone } from "date-fns-tz";
import { ru } from "date-fns/locale";
import { env } from "./env";
import { currentLocale, intlLocale } from "@/i18n";

/** Date formatting in the business time zone with Russian month/day names. */
export function fmt(date: Date, pattern: string) {
  return formatInTimeZone(date, env().TZ_BUSINESS, pattern, { locale: ru });
}

/** «Суббота, 21 ноября» над приветствием: RU как раньше (date-fns), LV через `Intl` (`lv-LV`: «sestdiena, 21. novembris»). */
export function dayLabel(date: Date): string {
  if (currentLocale() === "ru") return fmt(date, "EEEE, d MMMM");
  return new Intl.DateTimeFormat(intlLocale(), { timeZone: env().TZ_BUSINESS, weekday: "long", day: "numeric", month: "long" }).format(date);
}
