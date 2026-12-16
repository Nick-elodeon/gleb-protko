/**
 * 0062 «Правила расчёта» (owner 16.12): the calculation methods of estimates as data (src/lib/estimates/formulas).
 *  - estimate_formulas — versions ≥ 2 of a slot's formula (version 1 = the code's seed, formulas/registry.ts); the latest version of a
 *    key is in force for NEW estimates; who / when / why; «Вернуть эту версию» writes a new version with the old text.
 *  - estimate_golden — the estimates of the cabinet as of 16.12 («эталон»: hand-corrected by the owner): a snapshot of inputs, lines,
 *    totals and the hand edits found in them; a method change shows how an эталон would move.
 *  - estimate_method_requests — «Ждёт доработки»: a correction the assistant could not express as a formula; the owner is told in Telegram.
 */
import { pgTable, uuid, text, integer, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { estimates } from "./estimates";

export const estimateFormulas = pgTable("estimate_formulas", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Slot key (registry SLOTS: «curtain.fabric.width», «roman.tape.work»…). */
  key: text("key").notNull(),
  /** 2, 3, … (1 is the seed in code). */
  version: integer("version").notNull(),
  text: text("text").notNull(),
  /** Why (the owner's words or the assistant's explanation). */
  note: text("note").notNull().default(""),
  /** editor | assistant | rollback */
  source: text("source").$type<"editor" | "assistant" | "rollback">().notNull().default("editor"),
  /** The version a rollback brought back. */
  fromVersion: integer("from_version"),
  estimateId: uuid("estimate_id"),
  proposalId: uuid("proposal_id"),
  createdBy: uuid("created_by"),
  createdByName: text("created_by_name").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("estimate_formulas_key_version_idx").on(t.key, t.version), index("estimate_formulas_created_idx").on(t.createdAt)]);
export type EstimateFormulaRow = typeof estimateFormulas.$inferSelect;

export type GoldenSnapshot = {
  sourceText: string;
  /** The smart inputs of the positions (what was said), by position. */
  inputs: unknown[];
  /** Lines as the estimate has them: «Окно 1 · Virtuve · Audums Blek 24: 5.6 m × 24.00 € = 134.40 €». */
  lines: string[];
  totals: { total: number; positions: number[] };
};

export const estimateGolden = pgTable("estimate_golden", {
  estimateId: uuid("estimate_id").primaryKey().references(() => estimates.id, { onDelete: "cascade" }),
  number: integer("number").notNull(),
  totalCents: integer("total_cents").notNull().default(0),
  /** Filled by the migration (doc, rules_snap, source_text as they were), completed by `prepareGolden` (lines, totals). */
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull().default({}),
  /** Hand edits found in the estimate: «Окно 1 · Audums Blek 24: количество 5.2 → 5.6 (вручную)». Only facts present in the document. */
  edits: jsonb("edits").$type<string[]>().notNull().default([]),
  preparedAt: ts("prepared_at"),
  markedAt: ts("marked_at").notNull().defaultNow(),
});
export type EstimateGoldenRow = typeof estimateGolden.$inferSelect;

export const estimateMethodRequests = pgTable("estimate_method_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  estimateId: uuid("estimate_id").references(() => estimates.id, { onDelete: "set null" }),
  estimateNumber: integer("estimate_number"),
  /** The person's words. */
  text: text("text").notNull(),
  /** What the assistant understood and why a formula cannot say it. */
  summary: text("summary").notNull().default(""),
  /** new | in_progress | done */
  status: text("status").$type<"new" | "in_progress" | "done">().notNull().default("new"),
  createdBy: uuid("created_by"),
  createdByName: text("created_by_name").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("estimate_method_requests_status_idx").on(t.status, t.createdAt)]);
export type EstimateMethodRequestRow = typeof estimateMethodRequests.$inferSelect;
