/**
 * Lab (SPEC §4.7): one entity «Эксперимент» that walks the steps идея → гипотеза → план → идёт → итог → решение → знание.
 *   lab_items        ideas, experiments and learnings (kind), the card on the board
 *   lab_measurements numbers per day (auto from metric_daily or typed by hand)
 *   lab_reports      the written result and the decision (versions)
 * `hypotheses` is the pre-wave-3 table; `migrateHypotheses()` (src/lib/lab/migrate.ts) copies it into lab_items without loss
 * (same ids, so `posts.hypothesis_id` keeps pointing at the right card).
 */
import {
  pgTable, uuid, text, date, bigint, bigserial, integer, numeric, boolean, jsonb, index, uniqueIndex, check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum, hypothesisStatusEnum } from "./core";

export const hypotheses = pgTable("hypotheses", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  title: text("title").notNull(),
  ifThen: text("if_then").notNull().default(""),
  metric: text("metric").notNull().default(""),
  target: text("target").notNull().default(""),
  budget: text("budget").notNull().default(""),
  status: hypothesisStatusEnum("status").notNull().default("idea"),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  result: text("result").notNull().default(""),
  decision: text("decision").notNull().default(""), // scale | iterate | kill
  owner: text("owner").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const LAB_KINDS = ["idea", "experiment", "learning"] as const;
export type LabKind = (typeof LAB_KINDS)[number];
export const IDEA_STEPS = ["new", "triaged", "merged", "rejected", "done"] as const;
export const EXPERIMENT_STEPS = ["hypothesis", "plan", "running", "result", "decision", "closed", "cancelled"] as const;
export const LEARNING_STEPS = ["active", "stale"] as const;
export type IdeaStep = (typeof IDEA_STEPS)[number];
export type ExperimentStep = (typeof EXPERIMENT_STEPS)[number];
export type LearningStep = (typeof LEARNING_STEPS)[number];
export type LabStep = IdeaStep | ExperimentStep | LearningStep;
export const LAB_VERDICTS = ["works", "doesnt", "unclear", "no_data"] as const;
export type LabVerdict = (typeof LAB_VERDICTS)[number];

/** What `lab_items.data` holds, by kind (validated by zod in src/lib/lab/types.ts). */
export type LabData = Record<string, unknown>;

export const labItems = pgTable("lab_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Display number `E-7` (ideas and learnings share the counter). */
  number: bigint("number", { mode: "number" }).generatedAlwaysAsIdentity(),
  kind: text("kind").$type<LabKind>().notNull(),
  business: businessEnum("business"),
  /** idea → its experiments; experiment → its learning. */
  parentId: uuid("parent_id"),
  title: text("title").notNull(),
  step: text("step").$type<LabStep>().notNull(),
  /** «ждёт апрува», «ИИ готовит отчёт»: a label on the card, not a column. */
  statusNote: text("status_note").notNull().default(""),
  ownerId: uuid("owner_id"),
  data: jsonb("data").$type<LabData>().notNull().default({}),
  verdict: text("verdict").$type<LabVerdict>(),
  startedAt: ts("started_at"),
  endsAt: ts("ends_at"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  version: integer("version").notNull().default(1),
}, (t) => [
  index("lab_items_kind_step_idx").on(t.kind, t.step),
  index("lab_items_parent_idx").on(t.parentId),
  uniqueIndex("lab_items_number_idx").on(t.number),
  check("lab_items_kind_check", sql`${t.kind} in ('idea', 'experiment', 'learning')`),
]);

export const labMeasurements = pgTable("lab_measurements", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  itemId: uuid("item_id").notNull(),
  variant: text("variant").notNull().default("all"),
  metricKey: text("metric_key").notNull(),
  day: date("day").notNull(),
  value: numeric("value").notNull(),
  /** Observations behind the value (visits, messages sent…): the denominator of a share. */
  n: integer("n"),
  source: text("source").$type<"auto" | "manual">().notNull().default("manual"),
  note: text("note").notNull().default(""),
  excluded: boolean("excluded").notNull().default(false),
  excludedReason: text("excluded_reason"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("lab_measurements_uq").on(t.itemId, t.variant, t.metricKey, t.day, t.source),
  index("lab_measurements_item_idx").on(t.itemId, t.day),
]);

export const labReports = pgTable("lab_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  itemId: uuid("item_id").notNull(),
  version: integer("version").notNull().default(1),
  kind: text("kind").$type<"report" | "decision">().notNull(),
  /** The verdict the code computed when the report was written; never typed by a person or a model. */
  verdict: text("verdict").$type<LabVerdict>(),
  /** report: {tested, got, trust, caveats[]}; decision: {decision, keep[], improve[], remove[], next_hypotheses[], actions[]} */
  body: jsonb("body").$type<Record<string, unknown>>().notNull().default({}),
  aiRunId: uuid("ai_run_id"),
  approvalId: uuid("approval_id"),
  status: text("status").$type<"draft" | "accepted" | "rejected">().notNull().default("draft"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("lab_reports_uq").on(t.itemId, t.kind, t.version),
  index("lab_reports_item_idx").on(t.itemId),
]);

export type LabItem = typeof labItems.$inferSelect;
export type LabMeasurement = typeof labMeasurements.$inferSelect;
export type LabReport = typeof labReports.$inferSelect;
