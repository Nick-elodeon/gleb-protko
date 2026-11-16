/**
 * Lab: shared types, step words and the shapes of `lab_items.data` (client-safe: no database here).
 * One entity «Эксперимент» walks идея → гипотеза → план → идёт → итог → решение → знание (DECISIONS D-39).
 */
import { z } from "zod";
import type { LabItem, LabStep, LabVerdict } from "../db/schema";

export const EXPERIMENT_FLOW = ["hypothesis", "plan", "running", "result", "decision", "closed"] as const;

export const STEP_LABEL: Record<string, string> = {
  new: "Новая", triaged: "Разобрана", merged: "Слита", rejected: "Отклонена", done: "Воплощена",
  hypothesis: "Гипотеза", plan: "План", running: "Идёт", result: "Итог", decision: "Решение", closed: "Закрыт", cancelled: "Отменён",
  active: "Актуально", stale: "Устарело",
};
/** The stepper of the experiment page. */
export const STEPPER = [
  { key: "hypothesis", label: "Гипотеза" }, { key: "plan", label: "План" }, { key: "running", label: "Идёт" },
  { key: "result", label: "Итог" }, { key: "decision", label: "Решение" }, { key: "closed", label: "Знание" },
] as const;

export const DECISION_LABEL = { scale: "Масштабировать", iterate: "Доработать", kill: "Убрать" } as const;
export type DecisionKind = keyof typeof DECISION_LABEL;
export const VERDICT_LABEL: Record<LabVerdict, string> = { works: "Работает", doesnt: "Не работает", unclear: "Пока неясно", no_data: "Данные не пришли" };

/** Approval kinds the lab asks for (SPEC §4.2). */
export const LAB_APPROVAL = { hypotheses: "lab.hypotheses", launch: "lab.launch", report: "lab.report", decision: "lab.decision" } as const;
export type LabApprovalKind = (typeof LAB_APPROVAL)[keyof typeof LAB_APPROVAL];

/** Board columns (5, not 9: «ждёт апрува» is a label of the card). */
export const BOARD_COLUMNS = [
  { id: "ideas", title: "Идеи", hint: "сырые мысли" },
  { id: "hypotheses", title: "Гипотезы", hint: "Если… то… потому что… и план" },
  { id: "running", title: "Идут", hint: "срок и вердикт" },
  { id: "result", title: "Итог", hint: "что получилось" },
  { id: "decisions", title: "Решения", hint: "масштабировать, доработать, убрать" },
] as const;
export type BoardColumn = (typeof BOARD_COLUMNS)[number]["id"];

export function columnOf(item: Pick<LabItem, "kind" | "step">): BoardColumn | null {
  if (item.kind === "idea") return item.step === "new" || item.step === "triaged" ? "ideas" : null;
  if (item.kind !== "experiment") return null;
  switch (item.step) {
    case "hypothesis": case "plan": return "hypotheses";
    case "running": return "running";
    case "result": return "result";
    case "decision": case "closed": return "decisions";
    default: return null;
  }
}

export const labCode = (n: number) => `E-${n}`;

// ------------------------------------------------------------------ data shapes

const successRule = z.object({ op: z.enum(["gte", "lte"]), value: z.number().finite() });
const stopRule = z.object({ op: z.enum(["lt", "gt"]), value: z.number().finite() });
const prepTask = z.object({ title: z.string().min(1).max(200), assignee_job: z.string().max(40).optional(), due_days: z.number().int().min(0).max(60).optional() });

export const IdeaData = z.object({
  body: z.string().max(4000).default(""),
  source_kind: z.enum(["human", "feedback", "conversation", "data", "bot"]).default("human"),
  source_ref: z.string().max(200).nullish(),
  merged_into: z.string().uuid().nullish(),
  reject_reason: z.string().max(500).nullish(),
});
export type IdeaData = z.infer<typeof IdeaData>;

export const ExperimentData = z.object({
  if: z.string().max(600).default(""),
  then: z.string().max(600).default(""),
  because: z.string().max(600).default(""),
  metric_key: z.string().max(80).nullish(),
  baseline: z.number().finite().nullish(),
  target: z.number().finite().nullish(),
  success_rule: successRule.nullish(),
  stop_rule: stopRule.nullish(),
  duration_days: z.number().int().min(1).max(180).nullish(),
  budget_cents: z.number().int().min(0).max(100_000_00).nullish(),
  /** A price, an offer or a discount is part of the test: the launch always goes through an approval. */
  touches_price: z.boolean().default(false),
  channel: z.string().max(200).default(""),
  audience: z.string().max(300).default(""),
  variants: z.array(z.string().max(100)).max(4).default([]),
  prep_tasks: z.array(prepTask).max(10).default([]),
  content_briefs: z.array(z.string().max(500)).max(6).default([]),
  risks: z.array(z.string().max(300)).max(6).default([]),
  related_learning_ids: z.array(z.string().uuid()).max(6).default([]),
  /** The experiment whose decision produced this hypothesis. */
  follows: z.string().uuid().nullish(),
  /** Who wrote the hypothesis: a person, or the model (then a person has not read it yet). */
  authored_by: z.enum(["human", "ai"]).default("human"),
  /** Why it was finished before the term / cancelled. */
  early_reason: z.string().max(500).nullish(),
  cancel_reason: z.string().max(500).nullish(),
  /** The decision was applied (tasks and drafts created): ids for the card. */
  applied: z.object({ at: z.string(), task_ids: z.array(z.string()), draft_ids: z.array(z.string()).default([]) }).nullish(),
  /** Content A/B (wave 5, package F): two posts, one change, a metric from the post statistics. The verdict is computed by `content-ab-core.ts`. */
  content_ab: z.object({
    change: z.enum(["hook", "cover", "preset", "length", "time", "format", "caption", "other"]),
    change_note: z.string().max(300).default(""),
    metric: z.enum(["reach", "save_rate", "share_rate", "engagement_rate"]),
    min_lift: z.number().min(0.05).max(2).default(0.2),
    min_reach: z.number().int().min(50).max(1_000_000).default(500),
    min_days: z.number().int().min(1).max(30).default(3),
    variants: z.object({ A: z.object({ post_id: z.string().uuid().nullish() }), B: z.object({ post_id: z.string().uuid().nullish() }) }),
    /** Lesson candidate made after the decision (design_lessons.id). */
    lesson_id: z.string().uuid().nullish(),
  }).nullish(),
  /** Pre-wave-3 row kept verbatim by `migrateHypotheses()`. */
  legacy: z.record(z.string(), z.unknown()).nullish(),
});
export type ExperimentData = z.infer<typeof ExperimentData>;

export const LearningData = z.object({
  statement: z.string().min(1).max(500),
  verdict: z.enum(["works", "doesnt", "unclear", "no_data"]).nullish(),
  /** «когда применимо». */
  scope: z.string().max(300).default(""),
  experiment_id: z.string().uuid().nullish(),
  confirmed: z.number().int().default(0),
  refuted: z.number().int().default(0),
});
export type LearningData = z.infer<typeof LearningData>;

// ------------------------------------------------------------------ report bodies

export const ReportBody = z.object({
  tested: z.string().max(2000).default("").meta({ title: "Что тестировали" }),
  got: z.string().max(2000).default("").meta({ title: "Что получилось" }),
  trust: z.enum(["low", "ok", "high"]).default("low").meta({ title: "Доверие к результату", "x-labels": { low: "низкое", ok: "нормальное", high: "высокое" } }),
  caveats: z.array(z.string().max(300)).max(8).default([]).meta({ title: "Что могло обмануть" }),
});
export type ReportBody = z.infer<typeof ReportBody>;

export const DecisionBody = z.object({
  decision: z.enum(["scale", "iterate", "kill"]).meta({ title: "Решение", "x-labels": { scale: "Масштабировать", iterate: "Доработать", kill: "Убрать" } }),
  keep: z.array(z.string().max(300)).max(8).default([]).meta({ title: "Что оставить" }),
  improve: z.array(z.string().max(300)).max(8).default([]).meta({ title: "Что улучшить" }),
  remove: z.array(z.string().max(300)).max(8).default([]).meta({ title: "Что убрать" }),
  next_hypotheses: z.array(z.string().max(400)).max(3).default([]).meta({ title: "Следующие гипотезы" }),
  actions: z.array(z.object({
    title: z.string().min(1).max(200).meta({ title: "Что сделать" }),
    assignee_job: z.string().max(40).optional().meta({ title: "Кому (должность)" }),
    due_days: z.number().int().min(0).max(90).optional().meta({ title: "Через сколько дней" }),
  })).max(8).default([]).meta({ title: "Действия" }),
});
export type DecisionBody = z.infer<typeof DecisionBody>;

/** Words for what could mislead (generated from templates, not invented per case). */
export const CAVEAT_TEMPLATES = {
  small: "Данных мало: пара случайных дней может сдвинуть результат.",
  season: "Сезон и праздники могли повлиять на спрос.",
  other_changes: "В эти же дни менялось что-то ещё (акция, цены, реклама).",
  no_baseline: "Нет базы «до»: сравнивать не с чем.",
  manual: "Часть чисел внесена вручную.",
  excluded: "Часть дней исключена из подсчёта.",
} as const;

export type LabStepValue = LabStep;
