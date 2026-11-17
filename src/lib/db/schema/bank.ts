/**
 * Wave 6, package 6A «Банковская выписка и сопоставление»: statements (one row per uploaded file), their raw lines and the
 * saved CSV column profiles. Money is integer cents, signed: incoming > 0, outgoing < 0. Nothing here leaves the server.
 * A line is applied to a payment / an expense by a person (`status`: open → matched | ignored); `dedupe_key` makes a repeated upload idempotent.
 */
import { pgTable, uuid, text, integer, jsonb, date, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const BANK_LINE_STATUSES = ["open", "matched", "ignored"] as const;
export type BankLineStatus = (typeof BANK_LINE_STATUSES)[number];
export type CsvMapping = {
  delimiter?: string;
  /** Column headers (as written in the file). */
  date: string; valueDate?: string; amount?: string; credit?: string; debit?: string; direction?: string; currency?: string;
  counterparty?: string; counterpartyIban?: string; purpose?: string[]; reference?: string; bankRef?: string; accountIban?: string;
  dateFormat?: "auto" | "dmy" | "ymd" | "mdy"; decimal?: "auto" | "," | ".";
  /** Keep only rows whose `column` holds one of `values` (e.g. Swedbank record type 20, Revolut state COMPLETED). */
  onlyRows?: { column: string; values: string[] };
};

export const bankStatements = pgTable("bank_statements", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Null = the account serves both businesses. */
  business: businessEnum("business"),
  format: text("format").$type<"camt053" | "csv">().notNull(),
  fileName: text("file_name").notNull().default(""),
  fileSha256: text("file_sha256").notNull(),
  accountIban: text("account_iban").notNull().default(""),
  currency: text("currency").notNull().default("EUR"),
  periodFrom: date("period_from"),
  periodTo: date("period_to"),
  /** Lines in the file / lines stored by this upload / lines that were already known (a repeated period). */
  lineCount: integer("line_count").notNull().default(0),
  newCount: integer("new_count").notNull().default(0),
  duplicateCount: integer("duplicate_count").notNull().default(0),
  openingCents: integer("opening_cents"),
  closingCents: integer("closing_cents"),
  /** Name of the CSV profile used (built-in key or saved profile name). */
  profile: text("profile"),
  uploadedBy: uuid("uploaded_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("bank_statements_sha_idx").on(t.fileSha256),
  index("bank_statements_period_idx").on(t.periodFrom, t.periodTo),
]);

export const bankLines = pgTable("bank_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  statementId: uuid("statement_id").notNull(),
  accountIban: text("account_iban").notNull().default(""),
  bookedOn: date("booked_on").notNull(),
  valueOn: date("value_on"),
  /** Signed cents: incoming > 0, outgoing < 0. */
  amountCents: integer("amount_cents").notNull(),
  currency: text("currency").notNull().default("EUR"),
  counterparty: text("counterparty").notNull().default(""),
  counterpartyIban: text("counterparty_iban").notNull().default(""),
  purpose: text("purpose").notNull().default(""),
  reference: text("reference").notNull().default(""),
  bankRef: text("bank_ref").notNull().default(""),
  /** sha256 of (account, date, amount, currency, bank ref / counterparty / purpose / reference) + the n-th repeat inside a file. */
  dedupeKey: text("dedupe_key").notNull(),
  status: text("status").$type<BankLineStatus>().notNull().default("open"),
  /** What the line was applied to (a payment of an invoice / an order, or an expense). */
  paymentId: uuid("payment_id"),
  invoiceId: uuid("invoice_id"),
  orderId: uuid("order_id"),
  expenseId: uuid("expense_id"),
  ignoredReason: text("ignored_reason"),
  matchedBy: uuid("matched_by"),
  matchedAt: ts("matched_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("bank_lines_dedupe_idx").on(t.dedupeKey),
  index("bank_lines_statement_idx").on(t.statementId, t.bookedOn),
  index("bank_lines_status_idx").on(t.status),
  index("bank_lines_invoice_idx").on(t.invoiceId),
  index("bank_lines_expense_idx").on(t.expenseId),
  // one payment / one expense is the target of at most one line: a line cannot be applied twice, nor two lines to one expense
  uniqueIndex("bank_lines_payment_uniq").on(t.paymentId).where(sql`${t.paymentId} is not null`),
  uniqueIndex("bank_lines_expense_uniq").on(t.expenseId).where(sql`${t.expenseId} is not null`),
]);

/** A CSV column mapping saved by the owner / a person with finance (the built-in profiles live in code). */
export const bankProfiles = pgTable("bank_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  mapping: jsonb("mapping").$type<CsvMapping>().notNull(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("bank_profiles_name_idx").on(t.name)]);

export type BankStatement = typeof bankStatements.$inferSelect;
export type BankLine = typeof bankLines.$inferSelect;
export type BankProfile = typeof bankProfiles.$inferSelect;
