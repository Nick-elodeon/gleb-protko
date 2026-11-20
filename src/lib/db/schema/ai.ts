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
  // ---- wave 5 (package A): providers. Rows before wave 5 are Anthropic text calls.
  provider: text("provider").$type<AiProvider>().notNull().default("anthropic"),
  /** text | image | audio */
  modality: text("modality").$type<AiModality>().notNull().default("text"),
  /** Product feature for spend by feature (content-core `AiFeature`: carousel, image, plan, ads…). */
  feature: text("feature"),
  /** Billable units besides tokens: { images, audioSeconds }. */
  units: jsonb("units").$type<AiUnits>(),
  /** Worst-case estimate reserved while the call runs (counted in the budget until `cost_cents` is written). */
  reservedCents: numeric("reserved_cents", { precision: 10, scale: 4, mode: "number" }),
  // ---- 0025 ai_loop
  /** {"meta-ads-reading":"a1b2c3d4"}: версии скиллов в промпте. */
  skillVersions: jsonb("skill_versions").$type<Record<string, string>>(),
  /** design_lessons.id, которые ушли в контекст (`facts.owner_rules`). */
  rulesApplied: uuid("rules_applied").array(),
}, (t) => [
  uniqueIndex("ai_runs_idem_idx").on(t.idempotencyKey).where(sql`${t.idempotencyKey} is not null`),
  index("ai_runs_agent_idx").on(t.agentKey, t.createdAt),
  index("ai_runs_open_idx").on(t.status).where(sql`${t.status} in ('queued', 'running', 'manual_pending')`),
  index("ai_runs_entity_idx").on(t.entityType, t.entityId),
  index("ai_runs_contacts_idx").using("gin", t.contactIds),
]);
export type AiRun = typeof aiRuns.$inferSelect;

export type AgentModelTier = "fast" | "main";
export const AI_PROVIDERS = ["anthropic", "gemini"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export type AiModality = "text" | "image" | "audio";
export type AiUnits = { images?: number; audioSeconds?: number };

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
  /** 0025: по умолчанию 60 € (03-spec §7.4, решение до ответа Глеба на Q5). */
  monthlyCents: integer("monthly_cents").notNull().default(6000),
  alertPercent: smallint("alert_percent").notNull().default(80),
  /** `ai.allow_special_category` (privacy R4). Off; the gateway still blocks C3 without per-client consent. */
  allowSpecialCategory: boolean("allow_special_category").notNull().default(false),
  // ---- wave 5 (package A): Gemini (images, voice, JSON text). Same storage rules as the Anthropic key (C4).
  geminiKeyCipher: text("gemini_key_cipher"),
  geminiKeyKid: text("gemini_key_kid"),
  geminiKeyHint: text("gemini_key_hint"),
  geminiKeySetBy: uuid("gemini_key_set_by"),
  geminiKeySetAt: ts("gemini_key_set_at"),
  geminiTextModel: text("gemini_text_model").notNull().default("gemini-3.8-flash"),
  geminiImageModel: text("gemini_image_model").notNull().default("gemini-3.1-flash-lite-image"),
  geminiAudioModel: text("gemini_audio_model").notNull().default("gemini-3.8-flash"),
  /** Generated images per post (carousel). */
  maxImagesPerPost: smallint("max_images_per_post").notNull().default(4),
  /** Generated images per day (Riga), all posts. */
  maxImagesPerDay: smallint("max_images_per_day").notNull().default(20),
  /** Voice transcriptions per hour. */
  maxVoicePerHour: smallint("max_voice_per_hour").notNull().default(20),
  updatedBy: uuid("updated_by"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});
export type AiConfig = typeof aiConfig.$inferSelect;
