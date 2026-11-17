/**
 * Client data (wave 5, package 5E; privacy-security S6, GDPR Art. 12, 15, 17, 20).
 *
 * - `data_requests` — the journal of client requests (export / erasure / restriction): received date, the 30-day term, status,
 *   who did it. Created by hand by the owner (the request arrives by e-mail or messenger). No personal data inside: the
 *   contact is referenced by id, the channel is a word, the result is counts.
 * - `retention_reports` — what the daily retention worker WOULD delete (dry run). Ids and counts only. Nothing is deleted until
 *   the owner approves the `data.retention` approval that points to the report.
 * - `erasure_ledger` — one row per erased contact: salted hash of the id + counts. Lets an erasure be applied again after a
 *   restore from a backup (backups live 14 days). Irreversible and free of personal data.
 */
import { pgTable, uuid, text, jsonb, boolean, bigint, integer, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";

export const DATA_REQUEST_KINDS = ["export", "erase", "restrict", "other"] as const;
export type DataRequestKind = (typeof DATA_REQUEST_KINDS)[number];
export const DATA_REQUEST_STATUSES = ["received", "in_progress", "done", "rejected"] as const;
export type DataRequestStatus = (typeof DATA_REQUEST_STATUSES)[number];
export const DATA_REQUEST_CHANNELS = ["email", "telegram", "whatsapp", "instagram", "phone", "in_person", "other"] as const;
export type DataRequestChannel = (typeof DATA_REQUEST_CHANNELS)[number];

export const dataRequests = pgTable("data_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Display number «З-12». */
  number: bigint("number", { mode: "number" }).generatedAlwaysAsIdentity(),
  kind: text("kind").$type<DataRequestKind>().notNull(),
  contactId: uuid("contact_id"),
  /** Where the request came from (a word, no addresses). */
  channel: text("channel").$type<DataRequestChannel>().notNull().default("email"),
  receivedAt: ts("received_at").notNull().defaultNow(),
  /** Art. 12(3): one month. Default received + 30 days (settings `data.retention.requestDays`). */
  dueAt: ts("due_at").notNull(),
  status: text("status").$type<DataRequestStatus>().notNull().default("received"),
  /** The owner checked who asked (reply from the same channel as in the card). */
  identityChecked: boolean("identity_checked").notNull().default(false),
  handledBy: uuid("handled_by"),
  closedAt: ts("closed_at"),
  /** Free note for the team (no personal data: the card already has them). */
  note: text("note").notNull().default(""),
  /** `data.delete` approval of an erasure request. */
  approvalId: uuid("approval_id"),
  /** Counts of the carried out export / erasure. */
  result: jsonb("result").$type<Record<string, unknown>>().notNull().default({}),
  /** Task «за 5 дней до срока». */
  reminderTaskId: uuid("reminder_task_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("data_requests_status_due_idx").on(t.status, t.dueAt),
  index("data_requests_contact_idx").on(t.contactId),
]);

export const RETENTION_STATUSES = ["empty", "pending", "approved", "executed", "rejected", "expired"] as const;
export type RetentionStatus = (typeof RETENTION_STATUSES)[number];
export type RetentionRuleKey = "conversations" | "leads" | "waivers";
export type RetentionItem = { rule: RetentionRuleKey; contactId: string; /** the date the rule looked at (ISO) */ since: string };

export const retentionReports = pgTable("retention_reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  number: bigint("number", { mode: "number" }).generatedAlwaysAsIdentity(),
  status: text("status").$type<RetentionStatus>().notNull().default("pending"),
  /** The day of the run (YYYY-MM-DD, Riga): one report a day. */
  runDay: text("run_day").notNull(),
  /** Rules as they were (months). */
  rules: jsonb("rules").$type<Record<string, unknown>>().notNull().default({}),
  /** Counts per rule: {conversations: {contacts, messages}, leads: {contacts, ...}, waivers: {waivers}}. */
  summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
  /** Candidates: ids and the date only. */
  items: jsonb("items").$type<RetentionItem[]>().notNull().default([]),
  approvalId: uuid("approval_id"),
  decidedBy: uuid("decided_by"),
  executedAt: ts("executed_at"),
  /** What the approved run really did (counts). */
  executed: jsonb("executed").$type<Record<string, unknown>>(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("retention_reports_day_idx").on(t.runDay), index("retention_reports_status_idx").on(t.status)]);

export const erasureLedger = pgTable("erasure_ledger", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** sha256(salt : contact id). The id itself is not kept. */
  idHash: text("id_hash").notNull(),
  /** `request` (data.delete) or `retention` (data.retention). */
  source: text("source").notNull(),
  requestNumber: integer("request_number"),
  summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
  erasedAt: ts("erased_at").notNull().defaultNow(),
}, (t) => [index("erasure_ledger_hash_idx").on(t.idHash)]);

export type DataRequest = typeof dataRequests.$inferSelect;
export type RetentionReport = typeof retentionReports.$inferSelect;
export type ErasureLedgerRow = typeof erasureLedger.$inferSelect;
