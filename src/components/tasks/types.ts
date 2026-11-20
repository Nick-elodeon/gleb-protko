/** Serialized shapes passed from server pages to task components. */
import { t } from "@/i18n";
export type TaskStatusV = "todo" | "in_progress" | "waiting" | "done" | "cancelled";
export type PriorityV = "low" | "normal" | "high" | "urgent";
export type Person = { id: string; name: string; job: string; role?: string };
export type TaskRowV = {
  id: string; number: number; title: string; status: TaskStatusV; priority: PriorityV; business: "polar" | "homestory" | null;
  dueAt: string | null; assigneeId: string | null; assigneeName: string | null; createdBy: string | null; kind: string; labels: string[];
  comments: number; files: number; checkDone: number; checkTotal: number; subtasks: number; parentId: string | null;
  needsReview: boolean; reviewState: string | null; refKey: string | null; contactName: string | null; orderNumber: number | null;
};

export const STATUS_OPTIONS: { value: TaskStatusV; label: string; tone: "neutral" | "progress" | "waiting" | "done" | "muted" }[] = [
  { value: "todo", get label() { return t("tasks.types.kVypolneniyu"); }, tone: "neutral" },
  { value: "in_progress", get label() { return t("tasks.types.vRabote"); }, tone: "progress" },
  { value: "waiting", get label() { return t("tasks.types.zhdet"); }, tone: "waiting" },
  { value: "done", get label() { return t("common.common.gotovo"); }, tone: "done" },
  { value: "cancelled", get label() { return t("tasks.types.otmenena"); }, tone: "muted" },
];
export const PRIORITY_OPTIONS: { value: PriorityV; label: string; tone?: "neutral" | "problem" | "waiting" | "muted" }[] = [
  { value: "urgent", get label() { return t("tasks.types.srochno"); }, tone: "problem" },
  { value: "high", get label() { return t("tasks.types.vysokiy"); }, tone: "waiting" },
  { value: "normal", get label() { return t("tasks.types.obychnyy"); } },
  { value: "low", get label() { return t("tasks.types.nizkiy"); }, tone: "muted" },
];
export const statusLabel = (s: string) => STATUS_OPTIONS.find((o) => o.value === s)?.label ?? s;
export const BIZ_LABEL = { polar: "Polar", homestory: "HomeStory" } as const;
