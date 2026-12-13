/** «пн 1 дек, 12:00» — время выхода поста по Риге, без точек и запятых после дня недели. */
export function fmtWhen(value: Date | string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  if (isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(d).replace(/\./g, "").replace(/^(\S+),/, "$1");
}

import { SCHEDULE_MIN_LEAD_MS } from "@/lib/content/schedule-min";

/** Раньше этого момента ставить публикацию нельзя: один минимум для всех экранов и сервера (`schedule-min.ts`). */
export const MIN_LEAD_MS = SCHEDULE_MIN_LEAD_MS;
export const tooSoon = (iso: string | null | undefined) => !iso || Date.parse(iso) < Date.now() + MIN_LEAD_MS;
