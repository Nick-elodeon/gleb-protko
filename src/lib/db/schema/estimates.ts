/**
 * «Расчёт смет» HomeStory (0043): estimates, their catalog (fabrics, tapes, services, rails, Tkalns purchase prices, roman
 * mechanisms) and the calculation rules. The editable document lives in `estimates.doc` (src/lib/estimates/types.ts).
 */
import { pgTable, uuid, text, integer, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { contacts, orders } from "./crm";
import type { EstimateDoc, EstimateStatus } from "../../estimates/types";

export const estimates = pgTable("estimates", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Sequential number (the sheet's «Nr.»), unique. */
  number: integer("number").notNull(),
  status: text("status").$type<EstimateStatus>().notNull().default("draft"),
  /** Client name / room summary for the list and search (copied from the document on save). */
  title: text("title").notNull().default(""),
  clientName: text("client_name").notNull().default(""),
  doc: jsonb("doc").$type<EstimateDoc>().notNull(),
  /** Total with discount, cents — cached for the list (the document is the source). */
  totalCents: integer("total_cents").notNull().default(0),
  /** 0045: foreign keys, a deleted order / client leaves the estimate unlinked (never a dangling id). */
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
  dealId: uuid("deal_id"),
  /** КП made from this estimate. */
  quoteId: uuid("quote_id"),
  /** manual | text | voice | telegram | duplicate */
  source: text("source").notNull().default("manual"),
  sourceText: text("source_text").notNull().default(""),
  /** 0044: the calculation rules (work / tape / hook rates, montage, delivery zones) frozen when the estimate was made or its prices
   * were refreshed: changing the price screen never changes a saved estimate. null = current rules (older rows). */
  rulesSnap: jsonb("rules_snap").$type<Record<string, unknown>>(),
  /** Optimistic lock for autosave: every save increments it; a stale save gets 409. */
  rev: integer("rev").notNull().default(1),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("estimates_number_idx").on(t.number), index("estimates_updated_idx").on(t.updatedAt), index("estimates_order_idx").on(t.orderId), index("estimates_contact_idx").on(t.contactId)]);
export type Estimate = typeof estimates.$inferSelect;

export const estimateCatalog = pgTable("estimate_catalog", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** fabric | tape | service | rail | blind | hardware | tkalns | roman_mech */
  kind: text("kind").notNull(),
  /** Stable key (seed upserts by it): «fabric:yildiz 102», «tkalns:kr 10»… */
  code: text("code").notNull(),
  name: text("name").notNull(),
  unit: text("unit").notNull().default("m"),
  priceCents: integer("price_cents"),
  costCents: integer("cost_cents"),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  active: boolean("active").notNull().default(true),
  /** seed | manual: the seed never overwrites a row a person changed. */
  origin: text("origin").notNull().default("seed"),
  sort: integer("sort").notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("estimate_catalog_code_idx").on(t.code), index("estimate_catalog_kind_idx").on(t.kind)]);
export type EstimateCatalogRow = typeof estimateCatalog.$inferSelect;

/** Calculation rules over the defaults of src/lib/estimates/rules.ts (one active row; the math analysts' final rules go here). */
export const estimateRules = pgTable("estimate_rules", {
  key: text("key").primaryKey(),
  rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}),
  note: text("note").notNull().default(""),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * 0053: estimates learn from the owner's corrections (src/lib/estimates/learn.ts). One row per estimate made from a description:
 * the parser's first result (`draft`, a LearnShape), the shape the next diff starts from (`base`, the last learned one; null = draft),
 * the final estimate as a worked example for similar descriptions (`example`), the lessons the parser had (`lesson_ids`) and when the
 * edits of one session are learned (`due_at`: 2 minutes after the last edit).
 */
export const estimateLearning = pgTable("estimate_learning", {
  estimateId: uuid("estimate_id").primaryKey().references(() => estimates.id, { onDelete: "cascade" }),
  sourceText: text("source_text").notNull().default(""),
  /** The estimate's notes before the description was parsed (a re-parse puts them back, without the parser's own notes). */
  preNotes: text("pre_notes").notNull().default(""),
  draft: jsonb("draft").$type<Record<string, unknown>>().notNull(),
  base: jsonb("base").$type<Record<string, unknown>>(),
  example: jsonb("example").$type<{ text: string; result: string; kinds: string[] }>(),
  lessonIds: text("lesson_ids").array().notNull().default(sql`'{}'::text[]`),
  edits: integer("edits").notNull().default(0),
  events: integer("events").notNull().default(0),
  dueAt: ts("due_at"),
  learnedAt: ts("learned_at"),
  lastResult: jsonb("last_result").$type<Record<string, unknown>>(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("estimate_learning_due_idx").on(t.dueAt)]);
export type EstimateLearning = typeof estimateLearning.$inferSelect;

/**
 * 0054: «Помощник сметы» (src/lib/estimates/assistant.ts). One row per message of the person: the words, the attached photos, the
 * edit ops the assistant answered with (already pinned to position ids, so they re-apply to a changed estimate), the proposal shown
 * («было → стало», totals, rule, questions) and what became of it. The last 30 rows of an estimate are its chat history.
 */
export const estimateAssistant = pgTable("estimate_assistant", {
  id: uuid("id").primaryKey().defaultRandom(),
  estimateId: uuid("estimate_id").notNull().references(() => estimates.id, { onDelete: "cascade" }),
  createdBy: uuid("created_by"),
  text: text("text").notNull().default(""),
  /** Photo ids (estimate photos `assets.tags ∋ estimate:<id>` or attachments of the linked order). */
  images: jsonb("images").$type<string[]>().notNull().default([]),
  ops: jsonb("ops").$type<unknown[]>().notNull().default([]),
  proposal: jsonb("proposal").$type<Record<string, unknown>>().notNull().default({}),
  /** proposed | applied | dismissed */
  status: text("status").$type<"proposed" | "applied" | "dismissed">().notNull().default("proposed"),
  /** The estimate revision the proposal was computed for (another one at «Применить» → the ops run on the current estimate). */
  rev: integer("rev").notNull().default(1),
  /** «Запомнить для всех смет»: the estimate lesson made from the proposal's rule. */
  ruleLessonId: uuid("rule_lesson_id"),
  appliedAt: ts("applied_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("estimate_assistant_estimate_idx").on(t.estimateId, t.createdAt)]);
export type EstimateAssistantRow = typeof estimateAssistant.$inferSelect;
