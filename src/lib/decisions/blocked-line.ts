/** Pure: the one line under the feed (acceptance defect 10). */
import { t } from "@/i18n";
type Blocked = { id: string; title: string; reason: string; href: string };

/** One line for the owner instead of a list of old drafts (acceptance defect 10): «4 черновика без фото — открыть». */
export function blockedLine(blocked: Blocked[]): { text: string; href: string } | null {
  if (!blocked.length) return null;
  const n = blocked.length;
  const noFiles = blocked.filter((b) => b.reason === "нет файлов").length;
  if (noFiles === n) return { text: t("decisions.blockedLine.bezFoto", { n }), href: "/content/plan" };
  return { text: t("decisions.blockedLine.dorabotki", { n }), href: blocked[0].href };
}
