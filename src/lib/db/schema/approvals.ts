/** Approvals (wave 2B, SPEC §10): one queue of "approve / reject" for everything that needs a human before it happens. */
import { pgTable, uuid, text, integer, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const APPROVAL_STATUSES = ["pending", "approved", "rejected", "expired", "cancelled", "superseded"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export type ApprovalRisk = "low" | "medium" | "high";
export type ApprovalVia = "web" | "batch" | "telegram" | "delegate" | "system";
export type ApprovalCheck = { label: string; ok: boolean };

export const approvals = pgTable("approvals", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** `post.publish`, `quote.send`, `discount`, `campaign.send`, `expense`, `refund`, `rule.level_change`, `lab.*` … */
  kind: text("kind").notNull(),
  business: businessEnum("business"),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  /** Fingerprint of the object when the approval was asked; a different one at decision time = «Устарел». */
  entityVersion: text("entity_version"),
  title: text("title").notNull(),
  summary: text("summary").notNull().default(""),
  /** What will be applied. */
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  /** Exact text/values shown to the approver (server data, never typed by the client). */
  preview: jsonb("preview").$type<Record<string, unknown>>().notNull().default({}),
  checks: jsonb("checks").$type<ApprovalCheck[]>().notNull().default([]),
  /** «Почему так предлагает» (AI/rule reasoning). */
  why: text("why").notNull().default(""),
  risk: text("risk").$type<ApprovalRisk>().notNull().default("medium"),
  /** Can the action be undone after approval (shown in the card, blocks «batch» when false and not low-risk). */
  reversible: text("reversible").$type<"yes" | "no">().notNull().default("no"),
  amountCents: integer("amount_cents"),
  requestedBy: uuid("requested_by"),
  assigneeUserId: uuid("assignee_user_id"),
  assigneeRole: text("assignee_role"),
  status: text("status").$type<ApprovalStatus>().notNull().default("pending"),
  expiresAt: ts("expires_at"),
  snoozedUntil: ts("snoozed_until"),
  batchKey: uuid("batch_key"),
  /** Batch approvals are executed only after this moment («Отменить пакет» 10 min). */
  undoUntil: ts("undo_until"),
  aiRunId: uuid("ai_run_id"),
  runId: uuid("run_id"),
  decidedBy: uuid("decided_by"),
  decidedVia: text("decided_via").$type<ApprovalVia>(),
  decidedAt: ts("decided_at"),
  comment: text("comment"),
  rejectReason: text("reject_reason"),
  editedPayload: jsonb("edited_payload").$type<Record<string, unknown>>(),
  /** The effect was carried out (executor ran) at this time. */
  executedAt: ts("executed_at"),
  execError: text("exec_error"),
  /** Why it is not pending any more, when it is not a decision (expired, superseded, cancelled). */
  closedReason: text("closed_reason"),
  dedupeKey: text("dedupe_key"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("approvals_status_user_idx").on(t.status, t.assigneeUserId),
  index("approvals_status_role_idx").on(t.status, t.assigneeRole),
  index("approvals_entity_idx").on(t.entityType, t.entityId),
  index("approvals_expires_idx").on(t.expiresAt).where(sql`${t.status} = 'pending'`),
  index("approvals_batch_idx").on(t.batchKey).where(sql`${t.batchKey} is not null`),
  uniqueIndex("approvals_dedupe_idx").on(t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
]);

export type Approval = typeof approvals.$inferSelect;
