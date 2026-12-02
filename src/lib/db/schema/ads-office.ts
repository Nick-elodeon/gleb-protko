/**
 * «Офис маркетологов» (Google Ads): one row per analysis of one business and one period. Several expert roles read the same
 * aggregated numbers of the cabinet (`facts`), their notes are kept (`experts`), the chief writes one report with prioritized actions
 * (`report`). Only advertising metrics live here: no contact, no message, no search term typed by a person outside the cabinet report.
 * A report is a cache: the same business, period and numbers (`facts_hash`) return the stored report until «Пересчитать».
 * Never mixes businesses: `business` is required, the facts are read for that business only.
 */
import { pgTable, uuid, text, integer, jsonb, date, real, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

export type OfficeStatus = "queued" | "running" | "done" | "failed";

export const adsOfficeReports = pgTable("ads_office_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  platform: text("platform").notNull().default("google"),
  periodKey: text("period_key").notNull(),
  periodFrom: date("period_from").notNull(),
  periodTo: date("period_to").notNull(),
  status: text("status").$type<OfficeStatus>().notNull().default("queued"),
  progress: integer("progress").notNull().default(0),
  /** What the office is doing now, plain Russian («Аналитик считает…»). */
  stage: text("stage").notNull().default(""),
  /** The aggregated numbers every role read (`OfficeFacts`). */
  facts: jsonb("facts").$type<Record<string, unknown>>().notNull().default({}),
  factsHash: text("facts_hash").notNull().default(""),
  /** Notes of each role (`ExpertNote[]`). */
  experts: jsonb("experts").$type<Record<string, unknown>[]>().notNull().default([]),
  /** The consolidated report (`OfficeReport`). */
  report: jsonb("report").$type<Record<string, unknown>>(),
  /** `ai`: the roles were the model; `rules`: the model was not available, the report is made by the rules from the numbers. */
  mode: text("mode").$type<"ai" | "rules">().notNull().default("ai"),
  note: text("note").notNull().default(""),
  costCents: real("cost_cents").notNull().default(0),
  aiRunIds: jsonb("ai_run_ids").$type<string[]>().notNull().default([]),
  error: text("error"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  startedAt: ts("started_at"),
  finishedAt: ts("finished_at"),
}, (t) => [
  index("ads_office_reports_biz_idx").on(t.business, t.platform, t.createdAt),
  index("ads_office_reports_cache_idx").on(t.business, t.platform, t.periodFrom, t.periodTo, t.factsHash),
]);
export type AdsOfficeReport = typeof adsOfficeReports.$inferSelect;
