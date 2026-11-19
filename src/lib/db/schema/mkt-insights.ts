/**
 * M7 «ИИ-анализ маркетинга» (migration `m7_insights`): the one place of ideas and hypotheses of the marketing overview.
 *  - `marketing_analyses`: one row per run (scope = polar | homestory | all, period, aggregated facts, the summary, how it was made).
 *  - `marketing_insight_items`: ideas and hypotheses; the owner moves a hypothesis new → testing → confirmed / rejected. A row is kept
 *    across runs by `fingerprint` (the same idea of the next run does not come back as new, a rejected one is not offered again).
 * Only aggregated numbers live here: no contact, no message, no health data. «Принять» may open an idea in the Lab (`lab_item_id`).
 */
import { pgTable, uuid, text, integer, jsonb, date, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

export type InsightScope = "polar" | "homestory" | "all";
export type InsightKind = "idea" | "hypothesis";
export type InsightStatus = "new" | "testing" | "confirmed" | "rejected";
export type InsightPriority = "high" | "medium" | "low";

export const marketingAnalyses = pgTable("marketing_analyses", {
  id: uuid("id").primaryKey().defaultRandom(),
  scope: text("scope").$type<InsightScope>().notNull(),
  periodFrom: date("period_from").notNull(),
  periodTo: date("period_to").notNull(),
  days: integer("days").notNull(),
  /** The summary and the per-parameter notes (`AnalysisSummary`), already validated. */
  summary: jsonb("summary").$type<Record<string, unknown>>().notNull(),
  /** The aggregated numbers the text is made from (what the model saw). */
  facts: jsonb("facts").$type<Record<string, unknown>>().notNull(),
  /** `ai`: the model wrote the text; `rules`: the text is made by the rules from the numbers. */
  mode: text("mode").$type<"ai" | "rules">().notNull(),
  /** Why the model was not used (no key, budget, rejected answer), plain Russian. */
  note: text("note").notNull().default(""),
  trigger: text("trigger").$type<"manual" | "schedule">().notNull().default("manual"),
  aiRunId: uuid("ai_run_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("marketing_analyses_scope_idx").on(t.scope, t.createdAt)]);

export const marketingInsightItems = pgTable("marketing_insight_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  scope: text("scope").$type<InsightScope>().notNull(),
  business: businessEnum("business"),
  kind: text("kind").$type<InsightKind>().notNull(),
  /** Stable key of the idea (rule key or a hash of the title): the same idea in the next run is the same row. */
  fingerprint: text("fingerprint").notNull(),
  title: text("title").notNull(),
  /** `IdeaBody` / `HypothesisBody` (insights/types.ts). */
  body: jsonb("body").$type<Record<string, unknown>>().notNull(),
  channel: text("channel").notNull().default("all"),
  priority: text("priority").$type<InsightPriority>().notNull().default("medium"),
  status: text("status").$type<InsightStatus>().notNull().default("new"),
  source: text("source").$type<"ai" | "rules">().notNull(),
  /** In the latest run of its scope (a `new` item that the latest run did not repeat is hidden, not deleted). */
  current: boolean("current").notNull().default(true),
  analysisId: uuid("analysis_id"),
  labItemId: uuid("lab_item_id"),
  /** The owner's note on the decision («почему отклонили», «что получилось»). */
  note: text("note").notNull().default(""),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("marketing_insight_items_key_idx").on(t.scope, t.fingerprint),
  index("marketing_insight_items_scope_idx").on(t.scope, t.status),
]);
export type MarketingAnalysis = typeof marketingAnalyses.$inferSelect;
export type MarketingInsightItem = typeof marketingInsightItems.$inferSelect;
