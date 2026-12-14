/** Round 4: the words of the one number «Ждут вас» (groups.ts `waitingParts`): «Ждут вас: 13 — 3 поста, 5 решений, 5 задач». */
import { t } from "@/i18n";
import { waitingParts, type FeedGroup } from "./groups";

const PART: Record<FeedGroup, (n: number) => string> = {
  posts: (n) => t("decisions.waiting.part.posts", { n }), decisions: (n) => t("decisions.waiting.part.decisions", { n }), tasks: (n) => t("decisions.waiting.part.tasks", { n }),
};
/** «3 поста, 5 решений, 5 задач» (only the groups that have rows). */
export const waitingBreakdown = (groups: Record<FeedGroup, number>): string => waitingParts(groups).map((p) => PART[p.group](p.n)).join(", ");
/** «Ждут вас: 13 — 3 поста, 5 решений, 5 задач»; one group only → «Ждут вас: 3 — 3 поста» stays honest too. */
export function waitingLine(total: number, groups: Record<FeedGroup, number>): string {
  const parts = waitingBreakdown(groups);
  return parts ? `${t("decisions.waiting.total", { n: total })} — ${parts}` : t("decisions.waiting.total", { n: total });
}
