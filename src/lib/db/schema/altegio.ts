/**
 * Polar ← Altegio (0029): the full move of Polar out of Altegio (location 1359921) and the constant sync.
 * Every table is idempotent by its own `altegio_*` id (unique). Raw Altegio objects live in `raw` of these tables.
 *
 * PRIVACY: `polar_client_cards.altegio_comment` / `raw` and `bookings.altegio_comment` may hold health answers of Polar clients:
 * they are C3 for the AI (`src/lib/ai/classes.ts`, keys `polarClientCard*`, `altegioComment`, `altegioRaw`) and never leave the panel.
 */
import { pgTable, uuid, text, integer, numeric, jsonb, date, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

/** The Altegio client card of a Polar contact: what the CRM contact has no column for. One row per Altegio client. */
export const polarClientCards = pgTable("polar_client_cards", {
  id: uuid("id").primaryKey().defaultRandom(),
  contactId: uuid("contact_id").notNull(),
  altegioClientId: text("altegio_client_id").notNull(),
  /** male | female | null */
  gender: text("gender"),
  categories: jsonb("categories").$type<string[]>().notNull().default([]),
  discountPercent: numeric("discount_percent", { precision: 6, scale: 2 }).notNull().default("0"),
  /** C3 for the AI. */
  altegioComment: text("altegio_comment").notNull().default(""),
  /** Deposit / balance in Altegio, euro. */
  balance: numeric("balance", { precision: 12, scale: 2 }).notNull().default("0"),
  /** Paid for all time (Altegio `spent` / `sold_amount`), euro. */
  soldAmount: numeric("sold_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  visitsCount: integer("visits_count").notNull().default(0),
  firstVisitAt: ts("first_visit_at"),
  lastVisitAt: ts("last_visit_at"),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("polar_client_cards_altegio_idx").on(t.altegioClientId), index("polar_client_cards_contact_idx").on(t.contactId)]);
export type PolarClientCard = typeof polarClientCards.$inferSelect;

/** Gift cards (Altegio «сертификаты»). */
export const certificates = pgTable("certificates", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull().default("polar"),
  contactId: uuid("contact_id"),
  altegioCertificateId: text("altegio_certificate_id"),
  number: text("number").notNull().default(""),
  title: text("title").notNull().default(""),
  nominal: numeric("nominal", { precision: 12, scale: 2 }).notNull().default("0"),
  balance: numeric("balance", { precision: 12, scale: 2 }).notNull().default("0"),
  validUntil: date("valid_until"),
  /** active | used | expired | cancelled */
  status: text("status").notNull().default("active"),
  goodsTransactionId: text("goods_transaction_id"),
  issuedAt: ts("issued_at"),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: ts("synced_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("certificates_altegio_idx").on(t.altegioCertificateId), index("certificates_contact_idx").on(t.contactId)]);
export type Certificate = typeof certificates.$inferSelect;

/** Polar staff of Altegio: people without a sign-in to the panel (masters of the visits). */
export const polarStaff = pgTable("polar_staff", {
  id: uuid("id").primaryKey().defaultRandom(),
  altegioStaffId: text("altegio_staff_id").notNull(),
  name: text("name").notNull().default(""),
  position: text("position").notNull().default(""),
  specialization: text("specialization").notNull().default(""),
  active: boolean("active").notNull().default(true),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("polar_staff_altegio_idx").on(t.altegioStaffId)]);

export const POLAR_DIRECTORY_KINDS = ["location", "account", "payment_method", "service_category", "resource", "membership_type", "gift_card_type", "expense_item"] as const;
export type PolarDirectoryKind = (typeof POLAR_DIRECTORY_KINDS)[number];

/** Reference lists of Altegio: cash desks and accounts, payment methods, categories, resources, membership and gift card types. */
export const polarDirectory = pgTable("polar_directory", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<PolarDirectoryKind>().notNull(),
  altegioId: text("altegio_id").notNull(),
  title: text("title").notNull().default(""),
  /** Normalised facts (an account: `{ cash: true }`; a membership type: `{ sessions, validDays, price }`). */
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("polar_directory_kind_idx").on(t.kind, t.altegioId)]);

export const ALTEGIO_IMPORT_STEPS = ["directory", "clients", "client_stats", "records", "loyalty", "transactions", "goods", "finish"] as const;
export type AltegioImportStep = (typeof ALTEGIO_IMPORT_STEPS)[number];
export type AltegioImportCursor = { step: AltegioImportStep; page: number; /** loyalty: the last Altegio client id done. */ after?: string };
export type AltegioImportCounts = Partial<Record<"clients" | "clientsMerged" | "services" | "products" | "staff" | "resources" | "records" | "passes" | "certificates" | "payments" | "paymentsCents" | "expenses" | "expensesCents" | "requests", number>>;
/** An error for the owner: `code` → words (i18n `altegio.err.*`), `step` where it happened. No secrets, no client data. */
export type AltegioImportError = { at: string; step: string; code: string; detail?: string };

/** Runs of the import («Загрузить всё из Altegio») and of the nightly reconcile; the cursor lets a run continue where it stopped. */
export const altegioImportRuns = pgTable("altegio_import_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** full | nightly */
  kind: text("kind").notNull().default("full"),
  /** queued | running | done | failed */
  status: text("status").notNull().default("queued"),
  cursor: jsonb("cursor").$type<AltegioImportCursor>().notNull().default({ step: "directory", page: 1 }),
  counts: jsonb("counts").$type<AltegioImportCounts>().notNull().default({}),
  errors: jsonb("errors").$type<AltegioImportError[]>().notNull().default([]),
  /** Records from this date (YYYY-MM-DD) and money from this date. */
  sinceDay: text("since_day").notNull(),
  untilDay: text("until_day").notNull(),
  startedBy: uuid("started_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  startedAt: ts("started_at"),
  heartbeatAt: ts("heartbeat_at"),
  finishedAt: ts("finished_at"),
}, (t) => [index("altegio_import_runs_created_idx").on(t.createdAt)]);
export type AltegioImportRun = typeof altegioImportRuns.$inferSelect;
