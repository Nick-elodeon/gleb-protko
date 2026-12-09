/**
 * «Назад» туда, откуда пришли (SA `workspaceReturn`, `?returnTo=`): карточка поста открывается со ссылкой на экран-источник
 * (библиотека с её фильтрами, очередь, главная), и стрелка «Назад» ведёт обратно. Принимается только путь внутри панели:
 * не внешний адрес, не `//host`, без переводов строк, обратных слэшей и якорей.
 */
import { t } from "@/i18n";

export const RETURN_PREFIXES = ["/content", "/marketing", "/today", "/decisions"] as const;

export function safeReturnTo(value: string | string[] | null | undefined): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  if (!v || v.length > 600 || /[\\\r\n#]/.test(v) || !v.startsWith("/") || v.startsWith("//")) return null;
  const path = v.split("?")[0];
  if (path.split("/").some((seg) => seg === ".." || seg === "." || /^%2e(%2e)?$/i.test(seg))) return null;
  if (path === "/") return v;
  return RETURN_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`)) ? v : null;
}

/** `href` with `returnTo` of the screen the person is on (`current` = path + query). Empty `current` leaves the link as is. */
export function withReturnTo(href: string, current: string | null | undefined): string {
  const back = safeReturnTo(current);
  if (!back) return href;
  return `${href}${href.includes("?") ? "&" : "?"}returnTo=${encodeURIComponent(back)}`;
}

/** Подпись стрелки «Назад» по экрану-источнику. */
export function returnLabel(path: string): string {
  const p = path.split("?")[0];
  if (p === "/" || p === "/today") return t("content.postPage.backHome");
  if (p.startsWith("/content/library")) return t("content.postPage.backLibrary");
  if (p.startsWith("/content/queue")) return t("content.postPage.backQueue");
  // the plan's own views (P1-14): «Идеи недели» (`view=ideas`) and «Список идей» (`pl=list`) come back to «План», the calendar to «Календарь»
  if (p.startsWith("/content/plan") && /[?&](view=ideas|pl=list)\b/.test(path)) return t("content.postPage.plan");
  if (p.startsWith("/content/calendar") || /[?&]view=calendar\b/.test(path)) return t("content.postPage.kalendar");
  if (p.startsWith("/content/plan")) return t("content.postPage.plan");
  return t("content.postPage.backScreen");
}
