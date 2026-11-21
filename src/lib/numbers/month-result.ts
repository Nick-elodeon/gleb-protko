/**
 * «Итог месяца» (main screen of «Деньги»): both businesses side by side and ONE sentence. Every figure is a `Num` with period and source; the
 * businesses add up to the total (what belongs to no business is a line of its own, never lost in a difference).
 */
import type { Session } from "../auth";
import { can } from "../auth/can";
import type { Business } from "../db/schema";
import { monthRange } from "./period";
import { owed, type OwedFull } from "./debt";
import { profit, profitFromPnl, type Profit } from "./profit";
import { altegioUnpaidEstimate, received, type Received } from "./revenue";
import type { Num } from "./types";
import { t, intlLocale } from "@/i18n";

export const BIZ_NAME: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };

export type BizResult = { business: Business; name: string; received: Received; owed: OwedFull; profit: Profit; altegio: Num | null };
export type MonthResult = {
  month: string; today: string; businesses: BizResult[];
  total: Profit;
  /** What belongs to no business: shared expenses and cabinets bound to nobody (cents, > 0 reduces the total). */
  unallocatedCents: number;
  receivedTotal: Received; owedTotal: OwedFull;
  verdict: string;
};

const eur = (c: number) => `${(Math.abs(c) / 100).toLocaleString(intlLocale(), { maximumFractionDigits: 0 })} €`;

/** ONE sentence for the owner (pure). */
export function verdictOf(rows: { name: string; resultCents: number; adsCents: number; resultBeforeAdsCents: number; hasData: boolean }[], totalCents: number): string {
  const live = rows.filter((r) => r.hasData);
  if (!live.length) return t("numbers.month.none");
  const plus = live.filter((r) => r.resultCents >= 0), minus = live.filter((r) => r.resultCents < 0);
  if (!minus.length) return live.length > 1 ? t("numbers.month.bothPlus", { sum: eur(totalCents) }) : t("numbers.month.onePlus", { name: live[0].name, sum: eur(live[0].resultCents) });
  const why = (r: (typeof live)[number]) => (r.adsCents > 0 && r.resultBeforeAdsCents >= 0 ? t("numbers.month.whyAds", { ads: eur(r.adsCents) }) : r.adsCents > 0 ? t("numbers.month.whyAdsIn", { ads: eur(r.adsCents) }) : t("numbers.month.whyCosts"));
  if (!plus.length) return live.length > 1 ? t("numbers.month.bothMinus", { sum: eur(totalCents) }) : t("numbers.month.oneMinus", { name: live[0].name, why: why(live[0]) });
  return t("numbers.month.mixed", { plus: plus.map((r) => r.name).join(t("numbers.month.and")), minus: minus.map((r) => t("numbers.month.minusItem", { name: r.name, why: why(r) })).join("; ") });
}

/** Needs `finance.read` and `ads.read` (the ad money is inside the profit); without them `null` (the numbers are not even computed). */
export async function monthResult(s: Session, month: string, today: string, now = new Date(), only?: Business | "all"): Promise<MonthResult | null> {
  if (!can(s, "finance.read") || !can(s, "ads.read")) return null;
  const biz = only && only !== "all" ? s.businesses.filter((b) => b === only) : s.businesses;
  if (!biz.length) return null;
  const range = monthRange(month, today, "today");
  const [total, perBiz, recTotal, owedTotal] = await Promise.all([
    profit(biz, month, today, now),
    Promise.all(biz.map(async (b) => ({
      business: b, name: BIZ_NAME[b],
      received: await received([b], range), owed: await owed([b], today, now), profit: await profit([b], month, today, now),
      altegio: b === "polar" ? await altegioUnpaidEstimate([b], range) : null,
    }))),
    received(biz, range), owed(biz, today, now),
  ]);
  const businesses: BizResult[] = perBiz.map((x) => ({ ...x, altegio: x.altegio && (x.altegio.value ?? 0) > 0 ? x.altegio : null }));
  // from the P&L itself: a business without a revenue source has `profit.value = null`, but its expenses still belong to it, not to «nobody»
  const unallocated = biz.length >= 2 ? businesses.reduce((a, b) => a + b.profit.pnl.resultCents, 0) - total.pnl.resultCents : 0;
  const verdict = verdictOf(businesses.map((b) => ({
    name: b.name, resultCents: b.profit.value ?? 0, adsCents: b.profit.adsCents, resultBeforeAdsCents: (b.profit.value ?? 0) + b.profit.adsCents,
    // no revenue source → the profit is not computed, so the sentence does not call it «в минусе»
    hasData: b.profit.value != null && (b.profit.revenueCents !== 0 || b.profit.expensesCents !== 0 || (b.received.value ?? 0) !== 0),
  })), total.value ?? 0);
  return { month, today, businesses, total, unallocatedCents: unallocated, receivedTotal: recTotal, owedTotal, verdict };
}

export { profitFromPnl };
