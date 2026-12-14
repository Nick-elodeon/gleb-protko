/** Round 4/6: the words of the one number «Ждут вас» (groups.ts): «Ждут вас: 14 — 3 поста, 1 решение, 7 задач, 3 назначения». */
import { t } from "@/i18n";
import { waitingParts, type FeedGroup } from "./groups";

const PART: Record<FeedGroup, (n: number) => string> = {
  posts: (n) => t("decisions.waiting.part.posts", { n }), decisions: (n) => t("decisions.waiting.part.decisions", { n }),
  tasks: (n) => t("decisions.waiting.part.tasks", { n }), assignments: (n) => t("decisions.waiting.part.assignments", { n }),
};
/** The group heading everywhere (header sheet, /decisions, «Сегодня»): «Посты ждут одобрения (3)», «Решения (1)», «Задачи (7)», «Назначения (3)». */
const TITLE: Record<FeedGroup, (n: number) => string> = {
  posts: (n) => t("decisions.groups.posts", { n }), decisions: (n) => t("decisions.groups.decisions", { n }),
  tasks: (n) => t("decisions.groups.tasks", { n }), assignments: (n) => t("decisions.groups.assignments", { n }),
};
export const groupTitle = (g: FeedGroup, n: number): string => TITLE[g](n);
/** The chip word: «Посты», «Решения», «Задачи», «Назначения» (and «Все»). */
const CHIP: Record<FeedGroup | "all", () => string> = {
  all: () => t("common.common.vse"), posts: () => t("decisions.groups.chip.posts"), decisions: () => t("decisions.groups.chip.decisions"),
  tasks: () => t("decisions.groups.chip.tasks"), assignments: () => t("decisions.groups.chip.assignments"),
};
export const groupChipLabel = (g: FeedGroup | "all"): string => CHIP[g]();
/** «3 поста, 1 решение, 7 задач, 3 назначения» (only the groups that have rows). */
export const waitingBreakdown = (groups: Record<FeedGroup, number>): string => waitingParts(groups).map((p) => PART[p.group](p.n)).join(", ");
/** «Ждут вас: 14 — 3 поста, …»; one group only → «Ждут вас: 3 — 3 поста» stays honest too. */
export function waitingLine(total: number, groups: Record<FeedGroup, number>): string {
  const parts = waitingBreakdown(groups);
  return parts ? `${t("decisions.waiting.total", { n: total })} — ${parts}` : t("decisions.waiting.total", { n: total });
}
