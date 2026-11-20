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

const eur = (c: number) => `${(Math.abs(c) / 100).toLocaleString("ru-RU", { maximumFractionDigits: 0 })} €`;

/** ONE sentence for the owner (pure). */
export function verdictOf(rows: { name: string; resultCents: number; adsCents: number; resultBeforeAdsCents: number; hasData: boolean }[], totalCents: number): string {
  const live = rows.filter((r) => r.hasData);
  if (!live.length) return "Платежей и расходов за месяц пока нет.";
  const plus = live.filter((r) => r.resultCents >= 0), minus = live.filter((r) => r.resultCents < 0);
  if (!minus.length) return live.length > 1 ? `Оба бизнеса в плюсе: вместе ≈ ${eur(totalCents)}.` : `${live[0].name} в плюсе: ≈ ${eur(live[0].resultCents)}.`;
  const why = (r: (typeof live)[number]) => (r.adsCents > 0 && r.resultBeforeAdsCents >= 0 ? ` из-за рекламы ${eur(r.adsCents)}` : r.adsCents > 0 ? `: расходы больше выручки, в них реклама ${eur(r.adsCents)}` : ": расходы больше выручки");
  if (!plus.length) return live.length > 1 ? `Оба бизнеса в минусе: вместе ≈ −${eur(totalCents)}.` : `${live[0].name} в минусе${why(live[0])}.`;
  return `${plus.map((r) => r.name).join(" и ")} в плюсе, ${minus.map((r) => `${r.name} в минусе${why(r)}`).join("; ")}.`;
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
  const unallocated = biz.length >= 2 ? businesses.reduce((a, b) => a + (b.profit.value ?? 0), 0) - (total.value ?? 0) : 0;
  const verdict = verdictOf(businesses.map((b) => ({
    name: b.name, resultCents: b.profit.value ?? 0, adsCents: b.profit.adsCents, resultBeforeAdsCents: (b.profit.value ?? 0) + b.profit.adsCents,
    hasData: b.profit.revenueCents !== 0 || b.profit.expensesCents !== 0 || (b.received.value ?? 0) !== 0,
  })), total.value ?? 0);
  return { month, today, businesses, total, unallocatedCents: unallocated, receivedTotal: recTotal, owedTotal, verdict };
}

export { profitFromPnl };
