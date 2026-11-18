/** Competitors part of `RuleInput` (M5-5): K1 / K2 events of the last 7 days, snapshot counts, our CPC and share of the ad block. Reads only our tables. */
import { and, eq, gte, isNull, lte, sql, inArray } from "drizzle-orm";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { loadFeatureFlags } from "../../auth/flags";
import { campaignActive, loadPresence } from "../../competitors/events";
import { dayShift } from "../period";
import type { CompetitorRuleInput } from "./types";

export async function loadCompetitorRuleInput(business: Business, today: string): Promise<CompetitorRuleInput | undefined> {
  if ((await loadFeatureFlags())["ads.competitors"] !== true) return undefined;
  const E = schema.competitorEvents;
  const evs = await db().select().from(E).where(and(eq(E.business, business), gte(E.day, dayShift(today, -7)), isNull(E.dismissedAt), inArray(E.kind, ["new_advertiser", "advertiser_up", "our_gone", "competitor_gone"])));
  const rows = await loadPresence(business, today, 14);
  if (!evs.length && !rows.length) return undefined;
  const snapshots7: Record<string, number> = {};
  const nowUs = new Map<string, { us: number; n: number }>(), prevUs = new Map<string, { us: number; n: number }>();
  for (const r of rows) {
    if (r.day >= dayShift(today, -6)) { snapshots7[r.cluster] = (snapshots7[r.cluster] ?? 0) + r.snapshots; const a = nowUs.get(r.cluster) ?? { us: 0, n: 0 }; a.us += r.usAds; a.n += r.snapshots; nowUs.set(r.cluster, a); }
    else if (r.day >= dayShift(today, -13)) { const a = prevUs.get(r.cluster) ?? { us: 0, n: 0 }; a.us += r.usAds; a.n += r.snapshots; prevUs.set(r.cluster, a); }
  }
  const shareDrop: CompetitorRuleInput["shareDrop"] = {};
  for (const [cl, a] of nowUs) { const b = prevUs.get(cl); if (a.n > 0 && b && b.n > 0) shareDrop[cl] = { now: Math.round((a.us / a.n) * 100), before: Math.round((b.us / b.n) * 100) }; }

  const S = schema.adsStatsDaily;
  const avg = async (from: string, to: string) => {
    const [r] = await db().select({ spend: sql<number>`coalesce(sum(${S.spendCents}), 0)::float`, clicks: sql<number>`coalesce(sum(${S.clicks}), 0)::float` }).from(S)
      .where(and(eq(S.platform, "google"), eq(S.level, "campaign"), eq(S.business, business), gte(S.date, from), lte(S.date, to)));
    return r && r.clicks >= 20 ? r.spend / r.clicks : null;
  };
  const [last7, base14] = [await avg(dayShift(today, -7), dayShift(today, -1)), await avg(dayShift(today, -21), dayShift(today, -8))];
  return {
    events: evs.map((e) => ({ id: e.id, kind: e.kind as CompetitorRuleInput["events"][number]["kind"], cluster: e.keywordCluster, domain: (e.payload as { domain?: string }).domain ?? null, name: (e.payload as { competitor?: string }).competitor ?? null, day: e.day, text: e.text })),
    snapshots7, cpc: last7 !== null && base14 !== null ? { last7Cents: Math.round(last7), base14Cents: Math.round(base14) } : null, shareDrop, campaignActive: await campaignActive(business),
  };
}
