/** Words of a series in the reader's language: «Каждую неделю по пн и ср в 08:00 до 31 янв — 9 публикаций», «Серия: пн, ср 08:00». */
import { t as tl, intlLocale } from "@/i18n";
import type { SeriesSpec } from "@/lib/content/series/rule";
import type { CalendarSeries } from "@/lib/content/cal/types";

const ISO_SUNDAY_BASE = Date.UTC(2024, 0, 1); // a Monday
/** Short weekday name, ISO 1 = Monday («пн»). */
export function weekdayShort(iso: number, locale = intlLocale()): string {
  const d = new Date(ISO_SUNDAY_BASE + (iso - 1) * 86_400_000);
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(d).replace(/\.$/, "").toLowerCase();
}
/** «31 янв» */
export function dayShort(ymd: string, locale = intlLocale()): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${ymd}T12:00:00Z`)).replace(/\./g, "");
}
/** «пн, ср и пт» */
export function weekdayList(days: readonly number[], locale = intlLocale()): string {
  const names = [...days].sort((a, b) => a - b).map((d) => weekdayShort(d, locale));
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} ${tl("series.and")} ${names[names.length - 1]}`;
}

/** The live line under «Повторять» / «Несколько дат». */
export function seriesSummary(spec: SeriesSpec, n: number, dates: readonly string[] = []): string {
  if (spec.mode === "dates") {
    const list = dates.slice(0, 4).map((d) => dayShort(d)).join(", ") + (dates.length > 4 ? " …" : "");
    return tl("series.sum.dates", { n, list });
  }
  const r = spec.rule;
  const days = weekdayList(r.byWeekday);
  const head = r.freq === "weekly" ? (r.interval === 2 ? tl("series.sum.weekly2", { days }) : tl("series.sum.weekly", { days }))
    : r.freq === "daily" ? (r.interval === 2 ? tl("series.sum.daily2") : tl("series.sum.daily")) : tl("series.sum.weekdays");
  return tl("series.sum.tail", { head, time: r.time, until: dayShort(r.untilDate), n });
}

/** «пн, ср 08:00» for the calendar tooltip and panel (`series.label` wraps it as «Серия: …»). */
export function seriesShort(s: Pick<CalendarSeries, "mode" | "freq" | "interval" | "byWeekday" | "time">): string {
  if (s.mode === "dates") return tl("series.short.dates", { time: s.time });
  if (s.freq === "daily") return s.interval === 2 ? tl("series.short.daily2", { time: s.time }) : tl("series.short.daily", { time: s.time });
  if (s.freq === "weekdays") return tl("series.short.weekdays", { time: s.time });
  const days = [...s.byWeekday].sort((a, b) => a - b).map((d) => weekdayShort(d)).join(", ");
  return s.interval === 2 ? tl("series.short.weekly2", { days, time: s.time }) : tl("series.short.weekly", { days, time: s.time });
}
export const seriesLabel = (s: Parameters<typeof seriesShort>[0]) => tl("series.label", { text: seriesShort(s) });
