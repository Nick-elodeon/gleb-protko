/** Loader of the AI-analysis block (server side): rights, the latest analysis, the open and decided items. Money is only for `ads.read`. */
import type { Business, InsightScope, MarketingAnalysis, MarketingInsightItem } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { aiReady } from "@/lib/ai/config";
import { latestAnalysis, listItems } from "./store";
import type { AnalysisSummary } from "./types";

export type InsightsViewData = {
  scope: InsightScope;
  canRefresh: boolean; canDecide: boolean; aiReady: boolean;
  analysis: { id: string; createdAt: string; periodFrom: string; periodTo: string; days: number; mode: "ai" | "rules"; note: string; trigger: "manual" | "schedule"; summary: AnalysisSummary } | null;
  items: MarketingInsightItem[];
};

export function insightsScope(s: Session, scope: InsightScope): { read: boolean; refresh: boolean; decide: boolean } {
  const list: Business[] = scope === "all" ? s.businesses : [scope];
  const read = can(s, "ads.read") && (scope === "all" ? can(s, "marketing.view_all") : s.businesses.includes(scope));
  const refresh = read && (scope === "all" ? can(s, "marketing.view_all") && list.every((b) => can(s, "ads.analyze", { business: b })) : can(s, "ads.analyze", { business: scope }));
  const decide = read && (scope === "all" ? can(s, "marketing.view_all") : can(s, "ads.propose", { business: scope }));
  return { read, refresh, decide };
}

export async function loadInsights(s: Session, scope: InsightScope, opts: { channel?: string } = {}): Promise<InsightsViewData | null> {
  const r = insightsScope(s, scope);
  if (!r.read) return null;
  const [a, items, ready]: [MarketingAnalysis | null, MarketingInsightItem[], boolean] = await Promise.all([
    latestAnalysis(scope), listItems(scope, { channel: opts.channel, businesses: s.businesses }), aiReady().catch(() => false),
  ]);
  return {
    scope, canRefresh: r.refresh, canDecide: r.decide, aiReady: ready, items,
    analysis: a ? { id: a.id, createdAt: a.createdAt.toISOString(), periodFrom: a.periodFrom, periodTo: a.periodTo, days: a.days, mode: a.mode, note: a.note, trigger: a.trigger, summary: a.summary as unknown as AnalysisSummary } : null,
  };
}
