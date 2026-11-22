/**
 * Wave 5, package 5C «Деньги-минимум»: invoices (+ lines, number counters), expenses, payment links and the webhook journal.
 * Money is integer cents (`*_cents`). Numbers of invoices are assigned at issue time under a row lock (`invoice_counters`),
 * so a draft never burns a number and the series has no gaps. Nothing is deleted after issue: a credit note (`kind='credit'`) reverses.
 */
import { pgTable, uuid, text, integer, numeric, jsonb, date, index, uniqueIndex, primaryKey, boolean } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum, langEnum } from "./core";

export const INVOICE_STATUSES = ["draft", "issued", "partial", "paid", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export type InvoiceVat = { mode: "included" | "excluded" | "off"; rate: number };
export type InvoiceParty = { name: string; regNo?: string; vatNo?: string; address?: string; phone?: string; email?: string; iban?: string; bank?: string };

export const invoices = pgTable("invoices", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  /** invoice | credit (storno of an issued invoice). */
  kind: text("kind").$type<"invoice" | "credit">().notNull().default("invoice"),
  status: text("status").$type<InvoiceStatus>().notNull().default("draft"),
  /** Series prefix (PR / HS), year and sequence: set together with `number` at issue time. */
  series: text("series"),
  year: integer("year"),
  seq: integer("seq"),
  number: text("number"),
  contactId: uuid("contact_id").notNull(),
  orderId: uuid("order_id"),
  quoteId: uuid("quote_id"),
  /** A credit note points at the invoice it reverses. */
  reversesId: uuid("reverses_id"),
  issueDate: date("issue_date"),
  dueDate: date("due_date"),
  language: langEnum("language").notNull().default("ru"),
  currency: text("currency").notNull().default("EUR"),
  discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }).notNull().default("0"),
  discountLabel: text("discount_label").notNull().default(""),
  /** VAT mode and rate: frozen from the quote, or from settings at creation. */
  vat: jsonb("vat").$type<InvoiceVat>().notNull(),
  /** Seller and buyer as printed (frozen at issue; the buyer is editable in a draft). */
  seller: jsonb("seller").$type<InvoiceParty>().notNull().default({ name: "" }),
  buyer: jsonb("buyer").$type<InvoiceParty>().notNull().default({ name: "" }),
  note: text("note").notNull().default(""),
  subtotalCents: integer("subtotal_cents").notNull().default(0),
  discountCents: integer("discount_cents").notNull().default(0),
  netCents: integer("net_cents").notNull().default(0),
  vatCents: integer("vat_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull().default(0),
  /** Cached sum of the payments of this invoice (journal `payments.invoice_id`), refreshed by recordPayment. */
  paidCents: integer("paid_cents").notNull().default(0),
  issuedAt: ts("issued_at"),
  sentAt: ts("sent_at"),
  paidAt: ts("paid_at"),
  voidedAt: ts("voided_at"),
  voidReason: text("void_reason"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("invoices_number_idx").on(t.number).where(sql`${t.number} is not null`),
  uniqueIndex("invoices_series_seq_idx").on(t.series, t.year, t.seq).where(sql`${t.seq} is not null`),
  index("invoices_contact_idx").on(t.contactId),
  index("invoices_order_idx").on(t.orderId),
  index("invoices_issue_idx").on(t.issueDate),
]);

export const invoiceLines = pgTable("invoice_lines", {
  id: uuid("id").primaryKey().defaultRandom(),
  invoiceId: uuid("invoice_id").notNull(),
  position: integer("position").notNull().default(0),
  title: text("title").notNull(),
  qty: numeric("qty", { precision: 12, scale: 3 }).notNull().default("1"),
  unit: text("unit").notNull().default("шт"),
  /** Unit price as entered (gross for VAT mode `included`, net otherwise). */
  priceCents: integer("price_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull().default(0),
}, (t) => [index("invoice_lines_invoice_idx").on(t.invoiceId, t.position)]);

/** One row per (series, year): `last` is the last issued sequence. Locked `for update` while a number is assigned. */
export const invoiceCounters = pgTable("invoice_counters", {
  series: text("series").notNull(),
  year: integer("year").notNull(),
  last: integer("last").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.series, t.year] })]);

export const EXPENSE_STATUSES = ["draft", "needs_approval", "confirmed", "rejected", "void"] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];
/** What the model proposed from the receipt photo (never applied by itself; the person confirms). */
export type ExpenseSuggestion = { date?: string | null; amountCents?: number | null; vatCents?: number | null; supplier?: string | null; category?: string | null; runId?: string | null };

export const expenses = pgTable("expenses", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Null = shared by both businesses. */
  business: businessEnum("business"),
  status: text("status").$type<ExpenseStatus>().notNull().default("draft"),
  spentOn: date("spent_on"),
  amountCents: integer("amount_cents").notNull().default(0),
  vatCents: integer("vat_cents").notNull().default(0),
  supplier: text("supplier").notNull().default(""),
  /** Key of the category dictionary (settings `money.expenseCategories`). */
  category: text("category").notNull().default("other"),
  /** cash | card | transfer | other */
  method: text("method").notNull().default("card"),
  note: text("note").notNull().default(""),
  source: text("source").notNull().default("panel"),
  /** M1-8: an invoice of the ad platform itself (Meta/Google). Left out of the marketing spend of «Деньги» so it is not counted twice with `ads_daily_v`. */
  platformInvoice: boolean("platform_invoice").notNull().default(false),
  suggestion: jsonb("suggestion").$type<ExpenseSuggestion>(),
  /** 0029: the Altegio finance transaction (source `altegio`), without the client's phone. */
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  /** Idempotency key of the form / the bot message: a double submit cannot create two rows. */
  clientKey: text("client_key"),
  createdBy: uuid("created_by"),
  confirmedBy: uuid("confirmed_by"),
  confirmedAt: ts("confirmed_at"),
  voidedAt: ts("voided_at"),
  voidReason: text("void_reason"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("expenses_client_key_idx").on(t.clientKey).where(sql`${t.clientKey} is not null`),
  index("expenses_spent_idx").on(t.spentOn),
  index("expenses_biz_idx").on(t.business, t.status),
]);

/** A payment link made by a provider for an invoice (the provider is chosen by the owner; none is connected by default). */
export const paymentLinks = pgTable("payment_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  invoiceId: uuid("invoice_id").notNull(),
  provider: text("provider").notNull(),
  externalId: text("external_id").notNull(),
  url: text("url").notNull(),
  amountCents: integer("amount_cents").notNull(),
  /** active | paid | cancelled */
  status: text("status").notNull().default("active"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("payment_links_ext_idx").on(t.provider, t.externalId), index("payment_links_invoice_idx").on(t.invoiceId)]);

/** Idempotency journal of provider webhooks: one row per (provider, event id). No payload, no card data. */
export const paymentEvents = pgTable("payment_events", {
  provider: text("provider").notNull(),
  eventId: text("event_id").notNull(),
  kind: text("kind").notNull().default(""),
  invoiceId: uuid("invoice_id"),
  outcome: text("outcome").notNull().default("received"),
  receivedAt: ts("received_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.provider, t.eventId] })]);

export type Invoice = typeof invoices.$inferSelect;
export type InvoiceLine = typeof invoiceLines.$inferSelect;
export type Expense = typeof expenses.$inferSelect;
export type PaymentLink = typeof paymentLinks.$inferSelect;
