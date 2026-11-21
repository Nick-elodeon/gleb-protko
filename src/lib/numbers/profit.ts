/**
 * «Прибыль» (03-spec §5.2, B4/B7): payments without VAT − confirmed expenses without VAT (without the bills of Meta / Google) − AD MONEY. The ad money
 * comes from `ads-cost.ts`: the cabinets (or, for a month and platform where the business entered the platform's own bill, the bill: never both) with the
 * VAT policy `settings.finance.ads_vat_refundable`. The figure IS the cash P&L of the report (`loadPnl`): the report, the «Итог месяца», the
 * «Сегодня» line, the close snapshot and the accountant package cannot disagree. Cash only: nobody guesses what an unpaid invoice will bring.
 */
import type { Business } from "../db/schema";
import { loadPnl, type BizFilter, type PnlReport } from "../reports/pnl";
import { monthRange, rangeBounds, type NumRange } from "./period";
import { revenueSources } from "./revenue";
import { periodOf, type Num } from "./types";
import { t } from "@/i18n";

export type Profit = Num & {
  /** ≈: ad VAT is an assumption, or the cabinet data is not whole. */
  approx: boolean;
  /** The words under the number: «≈, допущение: НДС с рекламы не возвращается». `null` when nothing is assumed. */
  label: string | null;
  revenueCents: number;
  /** Expenses without VAT, AD MONEY INCLUDED; `adsCents` is the part of it. */
  expensesCents: number; adsCents: number; adsNetCents: number; adsVatCents: number;
  adsSource: "none" | "cabinet" | "bill" | "mixed";
  adsRefundable: boolean;
  /** The ad data is synced up to this day. */
  adsAsOf: string | null;
  pnl: PnlReport;
  /** No source of revenue at all (`revenueSources().any === false`): the profit is not computed (`value: null`), never «minus = only the ads». */
  noRevenue?: boolean;
};

export const adsVatAssumption = (): string => t("numbers.profit.assumption");

export function profitLabel(r: Pick<PnlReport["ads"], "cents" | "refundable" | "vatAssumed" | "vatCents">): string | null {
  if (r.cents <= 0) return null;
  if (r.refundable) return t("numbers.profit.refundable");
  return r.vatCents > 0 ? t("numbers.profit.assumed", { assumption: adsVatAssumption() }) : t("numbers.profit.vatInCabinet");
}

export const filterOf = (biz: Business[]): BizFilter => (biz.length >= 2 ? "both" : (biz[0] ?? "both"));

export function profitFromPnl(pnl: PnlReport, range: NumRange, scope: string): Profit {
  const a = pnl.ads;
  const label = profitLabel(a);
  return {
    value: pnl.resultCents, unit: "eur", period: periodOf(range), source: t("numbers.profit.source"), scope, caveat: label ?? undefined,
    approx: a.cents > 0, label,
    revenueCents: pnl.revenue.totalCents, expensesCents: pnl.expenses.totalCents, adsCents: a.cents, adsNetCents: a.netCents, adsVatCents: a.vatCents,
    adsSource: a.source, adsRefundable: a.refundable, adsAsOf: a.asOf, pnl,
  };
}

/** Profit of a month (cash method); the current month ends today (ad data: yesterday). */
export async function profit(biz: Business[], month: string, today: string, now = new Date()): Promise<Profit> {
  const range = monthRange(month, today, "today");
  const [pnl, src] = await Promise.all([loadPnl(month, "cash", filterOf(biz), now), revenueSources(biz, rangeBounds(range).to)]);
  const p = profitFromPnl(pnl, range, [...biz].sort().join("+") || "none");
  return src.any || pnl.revenue.totalCents !== 0 ? p : withoutRevenue(p);
}

/** No revenue source: the number is not computed (a dash on the screen) and says why. The P&L stays inside for the report. */
export function withoutRevenue(p: Profit): Profit {
  return { ...p, value: null, approx: false, label: null, caveat: t("numbers.profit.noRevenue"), reason: t("numbers.profit.noRevenue"), noRevenue: true };
}
