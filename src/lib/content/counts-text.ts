/** The plain line under every Content list header, built from `contentCounts` only (counts.ts): «N постов: X запланировано, Y ждут одобрения». */
import { t } from "@/i18n";
import type { ContentCounts } from "./counts";

export function countsLine(c: ContentCounts): string {
  if (!c.total) return t("content.counts.none");
  return t("content.counts.line", { total: c.total, scheduled: c.byStatus.scheduled, waiting: c.byStatus.waitingApproval });
}
/** AI proposals next to posts are never posts: «Идеи (не посты): N». Empty when there are none. */
export const proposalsLabel = (c: ContentCounts): string => (c.proposals ? t("content.counts.ideas", { n: c.proposals }) : "");
/** The whole line: posts, then ideas (separately labelled). */
export const countsHeadline = (c: ContentCounts): string => [countsLine(c), proposalsLabel(c)].filter(Boolean).join(" · ");
