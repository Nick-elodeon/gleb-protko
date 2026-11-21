/**
 * Fact list for the model: every aggregated number gets a short id (`pl.spend`, `hs.cpl_prev`, `hs.c1.spend`), the model refers to
 * `{f:id}` and the server puts the value in (same contract as `ai/render.ts`). Derived numbers (CTR, CPC, CPL, changes) are computed
 * here, never by the model. Names of campaigns / ads / search terms never enter a fact label: they travel as untrusted text.
 */
import type { UntrustedText } from "@/lib/ai/define-agent";
import { cpc, cpl, ctr } from "./rules";
import { BRAND_NAME } from "./rules";
import type { BizFacts, InsightFact, InsightFacts } from "./types";

const PREFIX = { polar: "pl", homestory: "hs" } as const;
const round1 = (n: number) => Math.round(n * 10) / 10;

export function bizFactList(b: BizFacts): InsightFact[] {
  const px = PREFIX[b.business], brand = b.business === "polar" ? "Polar" : "HomeStory";
  const out: InsightFact[] = [];
  const f = (key: string, label: string, value: number | string | null | undefined, unit: InsightFact["unit"]) => { if (value !== null && value !== undefined) out.push({ id: `${px}.${key}`, label: `${brand}: ${label}`, value, unit }); };
  const c = b.cur, p = b.prev;
  f("from", "период с", b.from, "date"); f("to", "период по", b.to, "date");
  f("spend", "расход", c.spendCents, "cents"); f("spend_prev", "расход в прошлом периоде", p?.spendCents, "cents");
  if (p && p.spendCents > 0) f("spend_chg", "изменение расхода, %", round1(((c.spendCents - p.spendCents) / p.spendCents) * 100), "pct");
  f("impr", "показы", c.impressions, "count"); f("clicks", "клики", c.clicks, "count"); f("clicks_prev", "клики в прошлом периоде", p?.clicks, "count");
  f("leads", "заявки по данным платформ", c.leads, "count"); f("leads_prev", "заявки в прошлом периоде", p?.leads, "count");
  const cp = cpl(c), cpP = p ? cpl(p) : null; f("cpl", "цена заявки", cp, "cents"); f("cpl_prev", "цена заявки в прошлом периоде", cpP, "cents"); f("cpl_target", "цель по цене заявки", b.targetCplCents, "cents");
  if (cp && b.targetCplCents) f("cpl_vs_target", "цена заявки к цели, %", Math.round((cp / b.targetCplCents) * 100), "pct");
  const ct = ctr(c), ctP = p ? ctr(p) : null;
  if (ct !== null) f("ctr", "CTR, %", round1(ct * 100 * 100) / 100, "pct"); if (ctP !== null) f("ctr_prev", "CTR в прошлом периоде, %", round1(ctP * 100 * 100) / 100, "pct");
  f("cpc", "цена клика", cpc(c), "cents"); f("cpc_prev", "цена клика в прошлом периоде", p ? cpc(p) : null, "cents");
  for (const pl of ["meta", "google"] as const) {
    const t = b.byPlatform[pl];
    if (t.spendCents > 0 || t.leads > 0) { f(`${pl}.spend`, `расход ${pl === "meta" ? "Meta" : "Google"}`, t.spendCents, "cents"); f(`${pl}.leads`, `заявки ${pl === "meta" ? "Meta" : "Google"}`, t.leads, "count"); f(`${pl}.cpl`, `цена заявки ${pl === "meta" ? "Meta" : "Google"}`, cpl(t), "cents"); }
  }
  if (b.budget) {
    f("budget", "месячный бюджет", b.budget.monthlyCents, "cents"); f("budget_mtd", "потрачено с начала месяца", b.budget.spentMtdCents, "cents");
    f("budget_pace", "бюджета потрачено, %", Math.round((b.budget.spentMtdCents / b.budget.monthlyCents) * 100), "pct"); f("month_elapsed", "месяца прошло, %", Math.round((b.budget.dayOfMonth / b.budget.daysInMonth) * 100), "pct");
  }
  // counts as facts too: the model may say «{f:hs.campaigns} кампании» (and «две кампании» passes the check only because this fact is 2)
  f("campaigns", "кампаний за период", b.campaigns.length, "count"); if (b.ads.length) f("ads_n", "объявлений с расходом в списке", b.ads.length, "count");
  b.campaigns.forEach((k, i) => { const n = i + 1; f(`c${n}.spend`, `кампания ${n}: расход`, k.spendCents, "cents"); f(`c${n}.leads`, `кампания ${n}: заявки`, k.leads, "count"); f(`c${n}.clicks`, `кампания ${n}: клики`, k.clicks, "count"); f(`c${n}.spend_prev`, `кампания ${n}: расход в прошлом периоде`, k.prevSpendCents, "cents"); f(`c${n}.leads_prev`, `кампания ${n}: заявки в прошлом периоде`, k.prevLeads, "count"); });
  b.ads.forEach((a, i) => { const n = i + 1; f(`a${n}.spend`, `объявление ${n}: расход`, a.spendCents, "cents"); f(`a${n}.clicks`, `объявление ${n}: клики`, a.clicks, "count"); f(`a${n}.leads`, `объявление ${n}: заявки`, a.leads, "count"); if (a.impressions >= 500) f(`a${n}.ctr`, `объявление ${n}: CTR, %`, round1((a.clicks / a.impressions) * 100 * 100) / 100, "pct"); if (a.frequency) f(`a${n}.freq`, `объявление ${n}: частота показов`, round1(a.frequency), "ratio"); f(`a${n}.ctr_drop`, `объявление ${n}: падение CTR от пика, %`, a.ctrDropPct, "pct"); });
  if (b.terms) { f("terms", "поисковых запросов Google", b.terms.terms, "count"); f("terms_waste_n", "запросов с расходом и без заявок", b.terms.wasteTerms, "count"); f("terms_waste", "расход на запросы без заявок", b.terms.wasteCents, "cents"); f("terms_cost", "расход на все запросы", b.terms.totalCostCents, "cents"); }
  if (b.content) { f("posts", "публикаций за период", b.content.posts, "count"); f("reach", "охват публикаций", b.content.reach, "count"); f("reach_prev", "охват в прошлом периоде", b.content.prevReach, "count"); f("engagement", "взаимодействий с публикациями", b.content.engagement, "count"); f("saves_shares", "сохранений и репостов", b.content.savesShares, "count"); }
  if (b.funnel) { f("crm_leads", "заявки из рекламы в CRM", b.funnel.leads, "count"); f("crm_leads_prev", "заявки в CRM в прошлом периоде", b.funnel.prevLeads, "count"); f("crm_results", b.business === "polar" ? "дошли до записи" : "дошли до замера", b.funnel.results, "count"); f("crm_paid", "оплатили", b.funnel.paid, "count"); f("crm_revenue", "выручка без НДС", b.funnel.revenueCents, "cents"); }
  return out;
}

export function factList(f: InsightFacts): InsightFact[] { return f.businesses.flatMap(bizFactList); }

/** Names and search terms: strangers' / free text, never inside a trusted fact. */
export function untrustedList(f: InsightFacts): UntrustedText[] {
  return f.businesses.flatMap((b) => {
    const out: UntrustedText[] = [];
    if (b.campaigns.length) out.push({ source: `${BRAND_NAME[b.business]}: названия кампаний`, text: b.campaigns.map((k, i) => `кампания ${i + 1} = ${k.name}`).join("; ") });
    if (b.ads.length) out.push({ source: `${BRAND_NAME[b.business]}: названия объявлений`, text: b.ads.map((a, i) => `объявление ${i + 1} = ${a.name}`).join("; ") });
    if (b.terms?.top.length) out.push({ source: `${BRAND_NAME[b.business]}: самые дорогие запросы без заявок`, text: b.terms.top.map((t) => t.term).join("; ") });
    return out;
  });
}
