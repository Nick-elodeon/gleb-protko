/**
 * ИИ-контур (03-spec §7.1, 01-ai-autonomy §1.2; миграция `0025_ai_loop`, хранитель схемы П5).
 *
 * - `ai_proposals` — одна запись на каждое предложение ИИ или правила: что предложено, на каких фактах, по каким правилам
 *   Глеба, что он решил (Да / Нет / правка / комментарий), что выполнено, что вышло через N дней. Один жизненный цикл для всех
 *   функций, поэтому точность агента — один SQL (`ai_agent_stats`).
 * - `ai_agent_stats` — вью (не таблица): n, доля «Да», доля правок, доля «хуже», точность, расход по окнам 14 и 30 дней.
 *
 * Пишет только `proposeAction()` (`src/lib/ai/loop/proposals.ts`); решение пишет `onApprovalDecided()`.
 */
import { pgTable, pgView, uuid, text, integer, jsonb, boolean, smallint, numeric, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

/** shadow — тень (уровень 1, Глеб не видит); pending — ждёт «Да»; дальше решение, выполнение и итог. */
export const AI_PROPOSAL_STATUSES = [
  "shadow", "pending", "approved", "rejected", "edited", "expired", "executing", "done", "failed", "reverted", "superseded", "needs_manual", "cancelled",
] as const;
export type AiProposalStatus = (typeof AI_PROPOSAL_STATUSES)[number];
export type AiProposalSource = "rule" | "ai" | "rule+ai";
export type AiProposalEffect = "internal" | "external_reversible" | "external_irreversible" | "manual";
export type AiProposalRisk = "low" | "medium" | "high";
/** Нормализованная причина «Нет» (01-ai-autonomy §1.4). */
export const REASON_CODES = ["wrong_numbers", "bad_timing", "too_risky", "off_brand_tone", "already_done", "not_now", "disagree_strategy", "client_context", "other"] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** Ожидание, которое потом проверяет `ai-outcomes`. */
export type ProposalExpected = { metric: string; direction: "up" | "down" | "same"; low?: number; high?: number; horizonDays: number };
export type OutcomeCheck = { at: string; horizonDays: number; source: string; metric: string; before: number | null; after: number | null; verdict: OutcomeVerdict };
export type OutcomeVerdict = "better" | "worse" | "unclear" | "too_little_data" | "n/a";
export type ProposalOutcome = {
  checks: OutcomeCheck[]; final: OutcomeVerdict; score?: number; note?: string;
  /** Тень: сделали ли люди похоже (`ai-shadow-compare`). */
  shadow?: { matched: boolean; by: string | null; comparedAt: string };
};
/** Ссылка на то, что сделал исполнитель. */
export type ActionRef = { type: "ads_actions" | "posts" | "tasks" | "messages" | "quotes" | "automation_runs" | "content_ideas" | "lab_items" | string; id: string };
/** Снимок факта: подпись, значение, единица. */
export type ProposalFact = { label?: string; value: unknown; unit?: string };

export const aiProposals = pgTable("ai_proposals", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  /** marketing_insights, content_plan_writer, rule:G2, … */
  agentKey: text("agent_key").notNull(),
  agentVersion: integer("agent_version").notNull().default(1),
  /** {"meta-ads-reading":"a1b2c3d4"} — хеши файлов скиллов (`loadSkills`). */
  skillVersions: jsonb("skill_versions").$type<Record<string, string>>().notNull().default({}),
  /** Функция: ads.pause, ads.budget, reply.draft, lead.next_action, content.slot, post.carousel, brief.daily… */
  fn: text("fn").notNull(),
  subjectType: text("subject_type"),
  subjectId: text("subject_id"),
  source: text("source").$type<AiProposalSource>().notNull().default("ai"),
  /** Снимок фактов на момент предложения (для backtest и спора «откуда цифра»). Без C3/C4 и без текста клиентов. */
  facts: jsonb("facts").$type<Record<string, ProposalFact | unknown>>().notNull().default({}),
  /** Что будет сделано (то же, что уйдёт в approvals.payload / исполнителю). */
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  /** Почему: текст со ссылками {f:id} и {r:x}. */
  why: text("why").notNull().default(""),
  /** design_lessons.id, которые модель обязана была учесть. */
  rulesApplied: uuid("rules_applied").array().notNull().default(sql`'{}'::uuid[]`),
  expected: jsonb("expected").$type<ProposalExpected>(),
  /** Самооценка модели 0..1: только для калибровки, не для решений. */
  confidence: numeric("confidence", { precision: 3, scale: 2, mode: "number" }),
  risk: text("risk").$type<AiProposalRisk>().notNull().default("medium"),
  amountCents: integer("amount_cents"),
  reversible: boolean("reversible").notNull().default(false),
  effect: text("effect").$type<AiProposalEffect>().notNull().default("internal"),
  /** Уровень автономии функции в момент создания (0..4). */
  tier: smallint("tier").notNull().default(3),
  status: text("status").$type<AiProposalStatus>().notNull().default("pending"),
  approvalId: uuid("approval_id"),
  aiRunId: uuid("ai_run_id"),
  decidedBy: uuid("decided_by"),
  decidedVia: text("decided_via"),
  decidedAt: ts("decided_at"),
  /** Дословный комментарий Глеба (текст или расшифровка голоса). */
  decisionComment: text("decision_comment"),
  /** Что исправил (ключи payload). */
  decisionEdit: jsonb("decision_edit").$type<Record<string, unknown>>(),
  reasonCode: text("reason_code").$type<ReasonCode>(),
  /** Комментарий разобран агентом `feedback_to_rule`: pending → done | skipped | failed. null — комментария нет. */
  feedbackState: text("feedback_state").$type<"pending" | "done" | "skipped" | "failed">(),
  actionRef: jsonb("action_ref").$type<ActionRef>(),
  executedAt: ts("executed_at"),
  /** Уровень 4: до этого момента действие можно отменить. */
  undoUntil: ts("undo_until"),
  outcomeDueAt: ts("outcome_due_at"),
  outcome: jsonb("outcome").$type<ProposalOutcome>(),
  /** Уроки, порождённые этим предложением. */
  lessonIds: uuid("lesson_ids").array().notNull().default(sql`'{}'::uuid[]`),
  /** Почему не показано или закрыто без решения (constraint, лимит, флаг). */
  blockedReason: text("blocked_reason"),
  /** fn + subject + окно: не плодить дубли. */
  dedupeKey: text("dedupe_key").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("ai_proposals_dedupe_idx").on(t.dedupeKey),
  index("ai_proposals_biz_status_idx").on(t.business, t.status),
  index("ai_proposals_agent_idx").on(t.agentKey, t.createdAt),
  index("ai_proposals_outcome_due_idx").on(t.outcomeDueAt).where(sql`${t.outcome} is null and ${t.status} = 'done'`),
  index("ai_proposals_subject_idx").on(t.subjectType, t.subjectId),
  index("ai_proposals_approval_idx").on(t.approvalId).where(sql`${t.approvalId} is not null`),
  index("ai_proposals_feedback_idx").on(t.feedbackState).where(sql`${t.feedbackState} = 'pending'`),
]);
export type AiProposal = typeof aiProposals.$inferSelect;
export type NewAiProposal = typeof aiProposals.$inferInsert;

/** Точность и цена агента по окнам 14 и 30 дней (SQL-вью из миграции 0025). */
export const aiAgentStats = pgView("ai_agent_stats", {
  agentKey: text("agent_key").notNull(),
  fn: text("fn").notNull(),
  windowDays: integer("window_days").notNull(),
  n: integer("n").notNull(),
  decided: integer("decided").notNull(),
  acceptRate: numeric("accept_rate", { mode: "number" }),
  editRate: numeric("edit_rate", { mode: "number" }),
  worseRate: numeric("worse_rate", { mode: "number" }),
  precision: numeric("precision", { mode: "number" }),
  shadowN: integer("shadow_n").notNull(),
  costCents: numeric("cost_cents", { mode: "number" }),
}).existing();
export type AiAgentStatsRow = typeof aiAgentStats.$inferSelect;
