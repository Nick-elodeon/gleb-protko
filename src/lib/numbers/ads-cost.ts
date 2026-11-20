/**
 * Ad money INSIDE the profit (B4/B7, 03-spec §5.2 «Прибыль»). One place decides what an ad euro costs the business:
 *
 *  1. SOURCE (never both): the cabinet figure of `adSpend` (Meta + Google as in the cabinet, without VAT, API over file, manual Google only for days the API
 *     does not cover), OR, for a month and a platform that has a confirmed platform bill of THAT business in «Расходы», the bill. The same euro is never
 *     counted from the cabinet and from the bill. A bill of nobody (shared) does not replace anything: it is shown as a control, the cabinets stay.
 *  2. VAT POLICY (`settings.finance.ads_vat_refundable`, default false = «НДС с рекламы не возвращается»): false → cost = cabinet spend + VAT
 *     (the share the accountant confirmed, else 21 %, `marketing/vat.ts`); true → cost = spend without VAT. A bill: false → the whole amount, true → amount − VAT.
 *
 * `RawAdSpend` is what the loader reads; `platformOf` / `isPlatformBill` are pure and shared with `assemblePnl` and the marketing money screen.
 */
import { getSetting } from "../settings";
import type { Business } from "../db/schema";
import { loadMoneySettings } from "../marketing/money";
import { withVat } from "../marketing/vat";
import { adSpend } from "./spend";
import { monthRange, dayShift } from "./period";

export type AdPlatform = "meta" | "google";
export const AD_PLATFORM_LABEL: Record<AdPlatform, string> = { meta: "Meta", google: "Google" };

/** One platform, one month, one business (`null` = cabinets bound to no business): what the cabinet counted and the VAT the policy would add. */
export type RawAdSpend = {
  month: string; platform: AdPlatform; business: Business | null;
  /** Last counted day range (the current month ends yesterday). */
  from: string; to: string;
  netCents: number;
  /** VAT on top of the cabinet figure (0 when the figure already holds VAT); counted as cost only when VAT is not refundable. */
  vatCents: number; vatPct: number; vatAssumed: boolean;
};
export type AdsInput = { rows: RawAdSpend[]; refundable: boolean; /** Last day the cabinets were synced (Meta/Google), for the caption. */ asOf: string | null };

const PLATFORM_SUPPLIER = /(?:\bmeta\b|facebook|instagram|google\s*ads|\bgoogle\b|adwords)/i;
const GOOGLE = /(?:google|adwords)/i;

/** A confirmed expense is a bill of the ad platform: the owner marked it, or it is a marketing expense of a supplier named Meta / Facebook / Google. */
export function isPlatformBill(e: { platformInvoice: boolean; category: string; supplier: string }): boolean {
  return e.platformInvoice || (e.category === "marketing" && PLATFORM_SUPPLIER.test(e.supplier));
}
/** Which platform a bill belongs to; a marked bill of an unreadable supplier is taken as Meta (the first cabinet), never silently dropped. */
export function platformOf(e: { supplier: string }): AdPlatform {
  return GOOGLE.test(e.supplier) ? "google" : "meta";
}

/** Cost of one cabinet row under the policy, in cents. */
export const adCost = (r: Pick<RawAdSpend, "netCents" | "vatCents">, refundable: boolean): number => r.netCents + (refundable ? 0 : r.vatCents);
/** Cost of a platform bill under the policy. */
export const billCost = (e: { amountCents: number; vatCents: number }, refundable: boolean): number => (refundable ? e.amountCents - e.vatCents : e.amountCents);

export async function loadAdsVatRefundable(): Promise<boolean> {
  return (await getSetting("finance.ads_vat_refundable")) === true;
}

/** Months `YYYY-MM` of a period with the days of each that the cabinets can have: the current month ends yesterday, a future month is skipped. */
export function adMonthRanges(months: string[], today: string): { month: string; from: string; to: string }[] {
  const yesterday = dayShift(today, -1);
  const out: { month: string; from: string; to: string }[] = [];
  for (const m of months) {
    const from = `${m}-01`;
    if (from > yesterday) continue;
    const r = monthRange(m, today, "yesterday");
    out.push({ month: m, from: r.from, to: r.to });
  }
  return out;
}

/** Reads the cabinets for the businesses of the view (`unassigned`: also cabinets bound to nobody). Rights are the caller's (the P&L is `finance.read`). */
export async function loadAdsInput(months: string[], businesses: Business[], unassigned: boolean, today: string): Promise<AdsInput> {
  const refundable = await loadAdsVatRefundable();
  const ranges = adMonthRanges(months, today);
  const settings = new Map(await Promise.all(businesses.map(async (b) => [b, await loadMoneySettings(b)] as const)));
  const rows: RawAdSpend[] = [];
  let asOf: string | null = null;
  for (const { month, from, to } of ranges) {
    const range = { ...monthRange(month, today, "yesterday") };
    const targets: { business: Business | null; scope: { biz: Business[]; unassigned: boolean } }[] = [
      ...businesses.map((b) => ({ business: b as Business | null, scope: { biz: [b], unassigned: false } })),
      ...(unassigned ? [{ business: null, scope: { biz: [] as Business[], unassigned: true } }] : []),
    ];
    for (const t of targets) {
      const sp = await adSpend(t.scope, range);
      if (sp.asOf && (!asOf || sp.asOf > asOf)) asOf = sp.asOf;
      const st = t.business ? settings.get(t.business) : null;
      const parts: [AdPlatform, number][] = [["meta", sp.parts[0].value ?? 0], ["google", sp.parts[1].value ?? 0]];
      for (const [platform, net] of parts) {
        if (net <= 0) continue;
        const v = withVat(net, st ?? { vatNonrecoverablePct: null }, { vatIncludedInSpend: st?.vatIncluded?.[platform] ?? null });
        rows.push({ month, platform, business: t.business, from, to, netCents: net, vatCents: v.vatCents, vatPct: v.pct, vatAssumed: v.assumed });
      }
    }
  }
  return { rows, refundable, asOf };
}
