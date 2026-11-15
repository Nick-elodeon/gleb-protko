/**
 * AI runtime (wave 3, package 3A; SPEC §4 `ai_runs`, `agent_settings`, §9.4).
 *
 * - `ai_runs` — one row per agent run, model call or manual step. No model call happens without a row (gateway).
 * - `agent_settings` — per-agent switch, model tier, monthly limit, owner's extra instructions.
 * - `ai_config` — single row (id = 1): encrypted API key (C4), global pause, monthly budget.
 */
import {
  pgTable, uuid, text, integer, jsonb, boolean, smallint, numeric, index, uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const AI_RUN_STATUSES = ["queued", "running", "succeeded", "failed", "manual_pending", "manual_done", "cancelled"] as const;
export type AiRunStatus = (typeof AI_RUN_STATUSES)[number];
export type AiRunMode = "ai" | "human";
/** How the owner treated the AI output (quality on «ИИ и бюджет»). */
export type AiRunReview = "accepted" | "edited" | "rejected";

export const aiRuns = pgTable("ai_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  agentKey: text("agent_key").notNull(),
  agentVersion: integer("agent_version").notNull().default(1),
  promptHash: text("prompt_hash"),
  mode: text("mode").$type<AiRunMode>().notNull(),
  status: text("status").$type<AiRunStatus>().notNull(),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  business: businessEnum("business"),
  /** automation_runs.id of the process step that started the agent. */
  runId: uuid("run_id"),
  /** Manual step: tasks.id (kind = 'ai_step'). */
  taskId: uuid("task_id"),
  /** Masked input / context as sent (kept 90 days). Never contains C3 or C4. */
  input: jsonb("input").$type<Record<string, unknown>>(),
  dataClassesSent: text("data_classes_sent").array().notNull().default(sql`'{}'::text[]`),
  redactionsCount: integer("redactions_count").notNull().default(0),
  contactIds: uuid("contact_ids").array().notNull().default(sql`'{}'::uuid[]`),
  output: jsonb("output").$type<unknown>(),
  /** Validation failures (schema / validate()). */
  issues: jsonb("issues").$type<unknown[]>(),
  model: text("model"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  cacheReadTokens: integer("cache_read_tokens"),
  costCents: numeric("cost_cents", { precision: 10, scale: 4, mode: "number" }),
  latencyMs: integer("latency_ms"),
  error: text("error"),
  /** Why the run went manual / was refused (no_key, budget, paused, disabled, special_category, no_ai_contact, depth). */
  reason: text("reason"),
  causationDepth: smallint("causation_depth").notNull().default(0),
  idempotencyKey: text("idempotency_key"),
  review: text("review").$type<AiRunReview>(),
  reviewNote: text("review_note"),
  createdBy: text("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
}, (t) => [
  uniqueIndex("ai_runs_idem_idx").on(t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  index("ai_runs_agent_idx").on(t.agentKey, t.createdAt),
  index("ai_runs_open_idx").on(t.status).where(sql`${t.status} in ('queued', 'running', 'manual_pending')`),
  index("ai_runs_entity_idx").on(t.entityType, t.entityId),
  index("ai_runs_contacts_idx").using("gin", t.contactIds),
]);
export type AiRun = typeof aiRuns.$inferSelect;

export type AgentModelTier = "fast" | "main";

export const agentSettings = pgTable("agent_settings", {
  agentKey: text("agent_key").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
  model: text("model").$type<AgentModelTier>().notNull().default("fast"),
  /** Per-agent monthly limit in cents (null = only the global budget applies). */
  monthlyCents: integer("monthly_cents"),
  extraInstructions: text("extra_instructions"),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
export type AgentSetting = typeof agentSettings.$inferSelect;

export const aiConfig = pgTable("ai_config", {
  id: smallint("id").primaryKey().default(1),
  /** C4: `encrypt()` of the Anthropic key; never sent to the browser. */
  keyCipher: text("key_cipher"),
  /** Fingerprint of the encryption key used (detects a changed AUTH_SECRET/ENCRYPTION_KEY). */
  keyKid: text("key_kid"),
  /** Last 4 characters, for «…a1b2» in the UI. */
  keyHint: text("key_hint"),
  keySetBy: uuid("key_set_by"),
  keySetAt: ts("key_set_at"),
  /** «⏸ Пауза ИИ»: every agent goes manual. */
  paused: boolean("paused").notNull().default(false),
  /** Global monthly budget, cents. 100 % reached → next call is manual. */
  monthlyCents: integer("monthly_cents").notNull().default(2000),
  alertPercent: smallint("alert_percent").notNull().default(80),
  /** `ai.allow_special_category` (privacy R4). Off; the gateway still blocks C3 without per-client consent. */
  allowSpecialCategory: boolean("allow_special_category").notNull().default(false),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
export type AiConfig = typeof aiConfig.$inferSelect;
