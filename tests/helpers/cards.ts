import type { AdInput, CampaignInput, DayRow, RuleInput } from "@/lib/marketing/cards/types";
import { dayShift } from "@/lib/marketing/period";

export const TODAY = "2026-11-18";
/** Day `n` days before TODAY (1 = yesterday). */
export const d = (n: number) => dayShift(TODAY, -n);

/** Rows for days `from..to` (counted back from today, inclusive; from >= to) with the same numbers. */
export function rows(fromAgo: number, toAgo: number, v: Partial<Omit<DayRow, "date">>): DayRow[] {
  const out: DayRow[] = [];
  for (let n = fromAgo; n >= toAgo; n--) out.push({ date: d(n), spendCents: v.spendCents ?? 0, impressions: v.impressions ?? 0, clicks: v.clicks ?? 0, leads: v.leads ?? 0 });
  return out;
}
export function crm(fromAgo: number, toAgo: number, perDay: number): { date: string; n: number }[] {
  const out: { date: string; n: number }[] = [];
  for (let n = fromAgo; n >= toAgo; n--) if (perDay) out.push({ date: d(n), n: perDay });
  return out;
}

export function campaign(o: Partial<CampaignInput> & { id?: string } = {}): CampaignInput {
  return { platform: "meta", id: o.id ?? "c1", name: o.name ?? "PRC | Meta | Leads | LV", days: [], crmLeads: [], tracking: "confirmed", ...o };
}
export function ad(o: Partial<Omit<AdInput, "days">> & { adId: string; days?: (DayRow & { frequency?: number | null })[] }): AdInput {
  return { adName: o.adName ?? o.adId, adsetId: "s1", campaignId: "c1", ...o, days: (o.days ?? []).map((x) => ({ ...x, frequency: x.frequency ?? null })) };
}

export function input(o: Partial<RuleInput> = {}): RuleInput {
  return {
    business: "polar", today: TODAY,
    targets: { cplCents: 1_000, monthlyBudgetCents: 90_000, budgetAssumed: false, dailyCapCents: null },
    campaigns: [], ads: [],
    month: { spentMtdCents: 0, dayOfMonth: 18, daysInMonth: 30, daysElapsed: 17 },
    health: { level: "green" }, lastDataDay: d(1),
    ...o,
  };
}
