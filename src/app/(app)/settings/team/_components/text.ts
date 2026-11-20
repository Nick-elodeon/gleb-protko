import { intlLocale, t } from "@/i18n";
import type { Biz, Job } from "./team-api";

export function jobLabel(j: string): string {
  switch (j) {
    case "owner": return t("team.job.owner");
    case "admin": return t("team.job.admin");
    case "manager": return t("team.job.manager");
    case "master": return t("team.job.master");
    case "smm": return t("team.job.smm");
    default: return j;
  }
}
export function jobHint(j: Job): string {
  switch (j) {
    case "owner": return t("team.jobHint.owner");
    case "admin": return t("team.jobHint.admin");
    case "manager": return t("team.jobHint.manager");
    case "master": return t("team.jobHint.master");
    case "smm": return t("team.jobHint.smm");
  }
}
export const bizLabel = (b: Biz[]): string => (b.length >= 2 ? t("team.biz.both") : b[0] === "polar" ? t("team.biz.polar") : t("team.biz.homestory"));
export const langLabel = (l: string): string => (l === "lv" ? t("team.lang.lv") : t("team.lang.ru"));

/** «Входил 5 мин назад»: относительное время словами выбранного языка. */
export function lastSeen(iso: string | null, now = Date.now()): string {
  if (!iso) return t("team.person.neverSignedIn");
  const min = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (min < 1) return t("team.person.seenNow");
  if (min < 60) return t("team.person.seenMin", { n: min });
  if (min < 24 * 60) return t("team.person.seenHours", { n: Math.floor(min / 60) });
  return t("team.person.seenDays", { n: Math.floor(min / 1440) });
}
/** «осталось 61 ч» для срока приглашения. */
export function leftText(iso: string, now = Date.now()): string {
  const h = Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 3_600_000));
  return t("team.invites.left", { n: h });
}
export const whenText = (iso: string): string => new Intl.DateTimeFormat(intlLocale(), { timeZone: "Europe/Riga", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
