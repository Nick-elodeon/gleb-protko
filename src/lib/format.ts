import { formatInTimeZone } from "date-fns-tz";
import { ru } from "date-fns/locale";
import { env } from "./env";

/** Date formatting in the business time zone with Russian month/day names. */
export function fmt(date: Date, pattern: string) {
  return formatInTimeZone(date, env().TZ_BUSINESS, pattern, { locale: ru });
}
