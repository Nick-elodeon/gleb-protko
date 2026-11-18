/** Pure helpers of the rule catalogue: windows, sums, plain-language evidence. */
import { fmtMoney } from "../../money";
import { dayShift, eachDay } from "../period";
import type { CardEvidence } from "../../db/schema/mkt-cards";
import type { CampaignInput, DayRow } from "../cards/types";

/** The last `n` complete days: [today − n, today − 1]. */
export const lastDays = (today: string, n: number) => ({ from: dayShift(today, -n), to: dayShift(today, -1) });

export type Sum = { spendCents: number; impressions: number; clicks: number; leads: number; days: number };
export function sumRows(rows: DayRow[], from: string, to: string): Sum {
  const out: Sum = { spendCents: 0, impressions: 0, clicks: 0, leads: 0, days: 0 };
  for (const r of rows) if (r.date >= from && r.date <= to) { out.spendCents += r.spendCents; out.impressions += r.impressions; out.clicks += r.clicks; out.leads += r.leads; if (r.spendCents > 0 || r.impressions > 0) out.days++; }
  return out;
}
export const sumCrm = (c: CampaignInput, from: string, to: string) => c.crmLeads.filter((x) => x.date >= from && x.date <= to).reduce((a, x) => a + x.n, 0);

export const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const eur = (c: number) => fmtMoney(Math.round(c));
const plural = (n: number, one: string, few: string, many: string) => { const a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; };
export const leadsWord = (n: number) => `${n} ${plural(n, "заявка", "заявки", "заявок")}`;
export const clicksWord = (n: number) => `${n} ${plural(n, "клик", "клика", "кликов")}`;

/** 14-day series for the mini chart (zero days included). */
export function series14(c: CampaignInput, today: string): NonNullable<CardEvidence["series"]> {
  const { from, to } = lastDays(today, 14);
  const byDay = new Map(c.days.map((d) => [d.date, d]));
  const crm = new Map(c.crmLeads.map((d) => [d.date, d.n]));
  return eachDay(from, to).map((day) => ({ day, spendCents: byDay.get(day)?.spendCents ?? 0, leads: crm.get(day) ?? 0 }));
}

/** Monthly run rate of a spend measured over `days` days. */
export const monthly = (spendCents: number, days: number) => (days > 0 ? Math.round((spendCents / days) * 30) : 0);
