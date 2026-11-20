/**
 * `ownerLine()`: the line of four numbers on «Сегодня» (03-spec §5.3): Получено · Нам должны · Новые заявки · Реклама: потрачено → заявок с рекламы.
 * Rights are checked HERE: without `finance.read` money is null, without `ads.read` the ad part is null (the number is not computed at all).
 * The caller prints each `Num` with its caption (`numCaption`).
 */
import type { Session } from "../auth";
import { can } from "../auth/can";
import { adScope } from "../ads/repo";
import { costPerLead } from "./cost";
import { owed as owedFn, type Owed } from "./debt";
import { profit as profitFn, type Profit } from "./profit";
import { crmLeads, type CrmLeads } from "./leads";
import { resolveRange, type NumRange } from "./period";
import { altegioUnpaidEstimate, received, type Received } from "./revenue";
import { adSpend, type AdSpend } from "./spend";
import type { Num } from "./types";

export type OwnerLine = {
  /** Month by today. */
  received: Received | null;
  /** Shown beside `received`, never inside: visits of Polar without a recorded payment. */
  altegioEstimate: Num | null;
  owed: Owed | null;
  /** New people in the CRM, month by today (`unanswered` inside). */
  leads: CrmLeads | null;
  ads: { spend: AdSpend; leads: CrmLeads; cost: Num } | null;
  /**
   * 5th number (W2): «Прибыль ≈» of the month by today, ad money inside; its `label` carries the assumption («≈, допущение: НДС с рекламы не возвращается»).
   * Needs `finance.read` and `ads.read` together (the ad money is inside the profit), otherwise null.
   */
  profit?: Profit | null;
  ranges: { money: NumRange; ads: NumRange };
};

export async function ownerLine(s: Session, today: string, opts: { business?: "polar" | "homestory" | "all" } = {}): Promise<OwnerLine> {
  const scope = adScope(s, opts.business);
  const money = resolveRange("mtd", today, "today");
  // ads: ONE default period for every screen with ad money (acceptance defect 6): 14 days by YESTERDAY, as /marketing and /ads
  const adsRange = resolveRange("14d", today, "yesterday");
  const canMoney = can(s, "finance.read") && scope.biz.length > 0;
  const canAds = can(s, "ads.read") && (scope.biz.length > 0 || scope.unassigned);
  const canProfit = canMoney && can(s, "ads.read") && scope.biz.length > 0;
  const [rec, est, owed, leads, adSp, adLeads, prof] = await Promise.all([
    canMoney ? received(scope.biz, money) : null,
    canMoney ? altegioUnpaidEstimate(scope.biz, money) : null,
    canMoney ? owedFn(scope.biz, today) : null,
    scope.biz.length ? crmLeads(scope, money) : null,
    canAds ? adSpend(scope, adsRange) : null,
    canAds ? crmLeads(scope, adsRange, { fromAds: true }) : null,
    canProfit ? profitFn(scope.biz, money.to.slice(0, 7), today) : null,
  ]);
  const ads = adSp && adLeads ? { spend: adSp, leads: adLeads, cost: costPerLead(adSp, adLeads) } : null;
  return { received: rec, altegioEstimate: est && (est.value ?? 0) > 0 ? est : null, owed, leads, ads, profit: prof, ranges: { money, ads: adsRange } };
}

