/** Serialized shapes passed from server pages to task components. */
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
  { value: "todo", label: "К выполнению", tone: "neutral" },
  { value: "in_progress", label: "В работе", tone: "progress" },
  { value: "waiting", label: "Ждёт", tone: "waiting" },
  { value: "done", label: "Готово", tone: "done" },
  { value: "cancelled", label: "Отменена", tone: "muted" },
];
export const PRIORITY_OPTIONS: { value: PriorityV; label: string; tone?: "neutral" | "problem" | "waiting" | "muted" }[] = [
  { value: "urgent", label: "Срочно", tone: "problem" },
  { value: "high", label: "Высокий", tone: "waiting" },
  { value: "normal", label: "Обычный" },
  { value: "low", label: "Низкий", tone: "muted" },
];
export const statusLabel = (s: string) => STATUS_OPTIONS.find((o) => o.value === s)?.label ?? s;
export const BIZ_LABEL = { polar: "Polar", homestory: "HomeStory" } as const;
