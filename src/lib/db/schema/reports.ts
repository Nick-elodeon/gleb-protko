/**
 * Wave 6, package 6B «P&L, закрытие месяца, пакет бухгалтеру»: one row per calendar month (`period` = «YYYY-MM», Europe/Riga).
 * A row exists from the moment the owner asks to close the month (it is the object of the approval `month.close`).
 * `status = 'closed'`: documents dated in the month are frozen (billing services refuse edits; storno / refund go to the current period).
 * Nothing is deleted: «Открыть заново» sets `status = 'open'` and appends to `history`.
 */
import { pgTable, uuid, text, integer, jsonb, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";

export const MONTH_CLOSE_STATUSES = ["open", "closed"] as const;
export type MonthCloseStatus = (typeof MONTH_CLOSE_STATUSES)[number];

export type CloseCheckSnapshot = { key: string; label: string; ok: boolean; count: number; note?: string };
/** Frozen figures at the moment of closing (cents). Both methods, all businesses; the report page compares them with the live numbers. */
export type CloseSnapshot = {
  cash: { revenueCents: number; expensesCents: number; resultCents: number };
  accrual: { revenueCents: number; expensesCents: number; resultCents: number };
  vat: { outputCents: number; inputCents: number };
  receivablesCents: number;
  checks: CloseCheckSnapshot[];
  /** Closed although some checks failed (the owner confirmed it). */
  forced: boolean;
  /** W2 (П4): ad money inside the result and the VAT policy it was counted under. Absent in months closed before W2. */
  ads?: { cents: number; netCents: number; vatCents: number; source: "none" | "cabinet" | "bill" | "mixed"; refundable: boolean; vatAssumed: boolean; unassignedCents: number; asOf: string | null };
  /** W2 (П4): profit (cash, ad money inside) per business and in total. Absent in months closed before W2. */
  profit?: { totalCents: number; polarCents: number; homestoryCents: number; unallocatedCents: number; label: string | null };
};
/**
 * 0025 (П4, B6/B7): прибыль на момент закрытия по бизнесам, с рекламой. `assumptions` — допущения расчёта (НДС с рекламы).
 * Форму наполняет П4 (`lib/numbers`); здесь только хранение.
 */
export type ProfitSnapshot = {
  computedAt: string;
  byBusiness: Record<string, { revenueCents: number; expensesCents: number; adsSpendCents: number; profitCents: number }>;
  totalProfitCents: number;
  assumptions: { adsVatRefundable: boolean; [k: string]: unknown };
};
export type CloseHistoryEntry = { at: string; by: string | null; action: "closed" | "reopened"; reason?: string; forced?: boolean };

export const monthCloses = pgTable("month_closes", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** «2026-10». */
  period: text("period").notNull(),
  status: text("status").$type<MonthCloseStatus>().notNull().default("open"),
  closedAt: ts("closed_at"),
  closedBy: uuid("closed_by"),
  /** The approval `month.close` that closed it. */
  approvalId: uuid("approval_id"),
  snapshot: jsonb("snapshot").$type<CloseSnapshot>(),
  /** 0025: прибыль с рекламой на момент закрытия (П4). */
  profitSnapshot: jsonb("profit_snapshot").$type<ProfitSnapshot>(),
  reopenedAt: ts("reopened_at"),
  reopenedBy: uuid("reopened_by"),
  reopenReason: text("reopen_reason"),
  reopenCount: integer("reopen_count").notNull().default(0),
  history: jsonb("history").$type<CloseHistoryEntry[]>().notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("month_closes_period_idx").on(t.period)]);

export type MonthClose = typeof monthCloses.$inferSelect;
