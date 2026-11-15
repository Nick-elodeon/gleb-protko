/** Engine: legacy automations, inbound webhooks, domain events (wave 2: automation_rules, automation_runs, approvals). */
import {
  pgTable, uuid, text, integer, jsonb, boolean, uniqueIndex, index, bigserial, bigint, smallint, real,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum, channelEnum } from "./core";

/** Event-triggered messages: booking reminders, win-back, order status updates. */
export const automations = pgTable("automations", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  key: text("key").notNull(),
  name: text("name").notNull(),
  trigger: text("trigger").notNull(), // booking_before | visit_after | inactive | order_stage | lead_new | birthday
  param: text("param").notNull().default(""), // hours / days / stage key
  channel: channelEnum("channel").notNull(),
  text: text("text").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  sent30d: integer("sent_30d").notNull().default(0),
}, (t) => [uniqueIndex("automations_key_idx").on(t.business, t.key)]);

/** Raw inbound webhooks: stored first, processed by the worker; dedupe by provider key. */
export const webhookEvents = pgTable("webhook_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  processedAt: ts("processed_at"),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("webhook_dedupe_idx").on(t.provider, t.dedupeKey)]);

/**
 * Transactional outbox of domain events (SPEC §4.4, §5). Written by emit(tx, …) in the producer's transaction.
 * Wave 0–1: write only. Wave 2: the engine dispatcher reads rows with dispatched_at/failed_at null. Kept 90 days.
 */
export const domainEvents = pgTable("domain_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull(),
  v: smallint("v").notNull().default(1),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  business: businessEnum("business"),
  actorKind: text("actor_kind").notNull().default("system"),
  actorId: text("actor_id"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  correlationId: uuid("correlation_id"),
  causationId: bigint("causation_id", { mode: "number" }),
  depth: smallint("depth").notNull().default(0),
  dedupeKey: text("dedupe_key"),
  occurredAt: ts("occurred_at").notNull().defaultNow(),
  dispatchedAt: ts("dispatched_at"),
  attempts: smallint("attempts").notNull().default(0),
  error: text("error"),
  failedAt: ts("failed_at"),
}, (t) => [
  index("domain_events_pending_idx").on(t.id).where(sql`${t.dispatchedAt} is null and ${t.failedAt} is null`),
  index("domain_events_entity_idx").on(t.entityType, t.entityId, t.occurredAt),
  uniqueIndex("domain_events_dedupe_idx").on(t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
]);

// ------------------------------------------------------------------ wave 2A: engine (SPEC §4.5)

/** Levels 0–4 (automation-architecture §0): 0 Вручную, 1 Только напомнить, 2 Подготовить по кнопке, 3 Спросить меня, 4 Сам. */
export type RuleLevel = 0 | 1 | 2 | 3 | 4;

/**
 * Per-rule settings (SPEC §4.5). Trigger, max level and logic live in code (`defineRule`, src/lib/engine).
 * `engine`: the rule is executed by the engine dispatcher; false = the legacy handler (settings.rules / automations) still runs
 * and the engine stays silent. Rules are switched one by one (ROADMAP 2A); both paths share the same refKeys, so a switch never
 * duplicates a task or a message. `business` null = both businesses (stored as '' in the key, SPEC: pk (key, coalesce(business,''))).
 */
export const automationRules = pgTable("automation_rules", {
  key: text("key").notNull(),
  business: text("business").notNull().default(""),
  enabled: boolean("enabled").notNull().default(true),
  level: smallint("level").notNull(),
  params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  engine: boolean("engine").notNull().default(false),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("automation_rules_pk").on(t.key, t.business)]);

export const RUN_STATUSES = ["pending", "running", "waiting", "succeeded", "failed", "skipped", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export type RunStep = { action: string; status: "ok" | "skipped" | "failed"; output?: unknown; error?: string; at: string };

/** One execution of one rule for one object (SPEC §4.5). `idempotency_key` unique: the same event/sweep hit never runs twice. */
export const automationRuns = pgTable("automation_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  ruleKey: text("rule_key").notNull(),
  business: businessEnum("business"),
  eventId: bigint("event_id", { mode: "number" }),
  triggerKind: text("trigger_kind").$type<"event" | "sweep" | "cron" | "manual">().notNull(),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  contactId: uuid("contact_id"),
  status: text("status").$type<RunStatus>().notNull().default("pending"),
  level: smallint("level"),
  effectiveLevel: smallint("effective_level"),
  /** Why the effective level is lower than the configured one, or why the run was skipped (words for the UI). */
  reason: text("reason"),
  steps: jsonb("steps").$type<RunStep[]>().notNull().default([]),
  approvalId: uuid("approval_id"),
  aiRunId: uuid("ai_run_id"),
  idempotencyKey: text("idempotency_key").notNull(),
  correlationId: uuid("correlation_id"),
  attempts: smallint("attempts").notNull().default(0),
  undoUntil: ts("undo_until"),
  savedMin: real("saved_min"),
  error: text("error"),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
}, (t) => [
  uniqueIndex("automation_runs_idem_idx").on(t.idempotencyKey),
  index("automation_runs_status_idx").on(t.status, t.startedAt),
  index("automation_runs_entity_idx").on(t.entityType, t.entityId),
  index("automation_runs_rule_idx").on(t.ruleKey, t.startedAt),
]);
export type AutomationRun = typeof automationRuns.$inferSelect;
export type AutomationRuleRow = typeof automationRules.$inferSelect;
