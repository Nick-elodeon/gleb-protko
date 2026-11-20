/** Relative due texts in Riga: «просрочено 16 ч», «сегодня 15:00», «завтра», «пт», «20 ноя». */
import { t as tl, intlLocale } from "@/i18n";
const TZ = "Europe/Riga";
const ymd = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(d);
const hm = (d: Date) => new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);
const WD = () => [tl("tasks.due.wd0"), tl("tasks.due.wd1"), tl("tasks.due.wd2"), tl("tasks.due.wd3"), tl("tasks.due.wd4"), tl("tasks.due.wd5"), tl("tasks.due.wd6")];

export function dayDiff(at: Date, now = new Date()) {
  return Math.round((Date.parse(ymd(at)) - Date.parse(ymd(now))) / 86_400_000);
}

export function dueText(iso: string | null, now = new Date()): { text: string; overdue: boolean } {
  if (!iso) return { text: "", overdue: false };
  const at = new Date(iso);
  const ms = now.getTime() - at.getTime();
  if (ms > 0) {
    const h = Math.floor(ms / 3_600_000);
    return { text: h < 1 ? tl("tasks.due.prosrochenoMin", { ms: Math.max(1, Math.floor(ms / 60_000)) }) : h < 48 ? tl("tasks.due.prosrochenoCh", { h }) : tl("tasks.due.prosrochenoDn", { h: Math.floor(h / 24) }), overdue: true };
  }
  const d = dayDiff(at, now);
  const t = hm(at);
  const time = t === "18:00" ? "" : ` ${t}`;
  if (d === 0) return { text: tl("tasks.due.segodnya", { time }), overdue: false };
  if (d === 1) return { text: tl("tasks.due.zavtra", { time }), overdue: false };
  const wd = WD()[new Date(`${ymd(at)}T00:00:00Z`).getUTCDay()];
  if (d < 7) return { text: `${wd}${time}`, overdue: false };
  return { text: new Intl.DateTimeFormat(intlLocale(), { timeZone: TZ, day: "numeric", month: "short" }).format(at) + time, overdue: false };
}

export type DueGroup = "overdue" | "today" | "tomorrow" | "week" | "later" | "none";
export const DUE_GROUPS: { key: DueGroup; label: string }[] = [
  { key: "overdue", get label() { return tl("tasks.common.prosrocheno"); } }, { key: "today", get label() { return tl("common.common.segodnya"); } }, { key: "tomorrow", get label() { return tl("tasks.common.zavtra"); } },
  { key: "week", get label() { return tl("tasks.due.naNedele"); } }, { key: "later", get label() { return tl("tasks.due.pozzhe"); } }, { key: "none", get label() { return tl("tasks.common.bezSroka"); } },
];
export function dueGroup(iso: string | null, now = new Date()): DueGroup {
  if (!iso) return "none";
  const at = new Date(iso);
  if (at.getTime() < now.getTime()) return "overdue";
  const d = dayDiff(at, now);
  return d <= 0 ? "today" : d === 1 ? "tomorrow" : d < 7 ? "week" : "later";
}
