/** Assemble `RuleInput` of one business from the database (reads ad data only through `ads/repo`). */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../../db";
import type { Business } from "../../db/schema";
import { adsCampaignDays, adsLastDay, adsTotals, loadAdRows } from "../../ads/repo";
import { trackingHealth } from "../../tracking/health";
import { TZ } from "../../time";
import { resolveTargets } from "../targets";
import { loadGoogleRuleInput } from "./input-google";
import { loadCompetitorRuleInput } from "./input-competitors";
import { dayShift } from "../period";
import type { TrackingState } from "../rules/guards";
import type { AdInput, CampaignInput, RuleInput } from "./types";

const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
export const daysInMonthOf = (today: string) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();

/** CRM leads per campaign name and Riga day, plus the campaigns that have Lead Ads forms (deterministic attribution). */
async function crmByCampaign(business: Business, from: string, to: string) {
  const D = schema.deals;
  const day = sql<string>`((${D.createdAt}) at time zone 'Europe/Riga')::date::text`;
  return db().select({ campaign: D.campaign, source: D.source, day, n: sql<number>`count(*)::int` })
    .from(D).where(and(eq(D.business, business), sql`${D.campaign} is not null`, gte(D.createdAt, dayStart(from)), lt(D.createdAt, dayStart(dayShift(to, 1)))))
    .groupBy(D.campaign, D.source, day);
}

export async function loadRuleInput(business: Business, today: string): Promise<RuleInput> {
  const yesterday = dayShift(today, -1), from28 = dayShift(today, -28), from14 = dayShift(today, -14);
  const scope = { biz: [business], unassigned: false };
  const [targets, campDays, adRows, last, health, mtd, crm, confirmations] = await Promise.all([
    resolveTargets(business, today),
    adsCampaignDays(scope, from28, yesterday),
    loadAdRows(scope, from14, yesterday),
    adsLastDay(scope),
    trackingHealth(business, from28, yesterday),
    adsTotals(scope, `${today.slice(0, 7)}-01`, yesterday),
    crmByCampaign(business, from28, yesterday),
    db().select().from(schema.marketingTrackingConfirmations).where(and(eq(schema.marketingTrackingConfirmations.business, business), eq(schema.marketingTrackingConfirmations.confirmed, true))),
  ]);
  const confirmed = new Set(confirmations.map((c) => `${c.platform}:${c.campaignId}`));
  const byCampaign = new Map<string, CampaignInput>();
  for (const r of campDays) {
    const key = `${r.platform}:${r.campaignId}`;
    const c = byCampaign.get(key) ?? { platform: r.platform === "google" ? "google" : "meta", id: r.campaignId, name: r.campaignName, days: [], crmLeads: [], tracking: "unconfirmed" as TrackingState };
    c.days.push({ date: r.date, spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads });
    byCampaign.set(key, c);
  }
  const byName = new Map<string, CampaignInput[]>();
  for (const c of byCampaign.values()) byName.set(norm(c.name), [...(byName.get(norm(c.name)) ?? []), c]);
  for (const r of crm) {
    for (const c of byName.get(norm(r.campaign)) ?? []) {
      const slot = c.crmLeads.find((x) => x.date === r.day);
      if (slot) slot.n += r.n; else c.crmLeads.push({ date: r.day, n: r.n });
      if (r.source === "meta_lead" && c.tracking === "unconfirmed") c.tracking = "deterministic";
    }
  }
  for (const [key, c] of byCampaign) if (confirmed.has(key)) c.tracking = "confirmed";

  const ads = new Map<string, AdInput>();
  for (const r of adRows) {
    if (!r.adId) continue;
    const a = ads.get(r.adId) ?? { adId: r.adId, adName: r.adName || r.adId, adsetId: r.adsetId ?? null, campaignId: r.campaignId, days: [] };
    a.days.push({ date: r.date, spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads, frequency: r.frequency ?? null });
    ads.set(r.adId, a);
  }
  const dim = daysInMonthOf(today);
  const google = await loadGoogleRuleInput(business, today);
  // M3-8: creative rules see per-creative totals only when the owner switched creative analytics on
  const { loadFeatureFlags } = await import("../../auth/flags");
  const creatives = (await loadFeatureFlags())["ads.creatives"] === true ? await (await import("../creative/analytics")).loadCreatives(business, today) : undefined;
  const competitors = await loadCompetitorRuleInput(business, today);
  // M6-6: tracking rules see the attribution journal only when the owner switched the funnel on
  const tracking = (await loadFeatureFlags())["ads.attribution"] === true ? await (await import("../../tracking/rule-input")).loadTrackingRuleInput(business, today, campDays) : undefined;
  return {
    ...(tracking ? { tracking } : {}),
    ...(creatives ? { creatives } : {}),
    business, today,
    targets: {
      cplCents: targets.values.cplCents, monthlyBudgetCents: targets.values.monthlyBudgetCents,
      budgetAssumed: targets.assumed.monthlyBudgetCents, dailyCapCents: targets.values.dailyCapCents,
    },
    campaigns: [...byCampaign.values()], ads: [...ads.values()],
    month: { spentMtdCents: mtd.spendCents, dayOfMonth: Number(today.slice(8, 10)), daysInMonth: dim, daysElapsed: Number(today.slice(8, 10)) - 1 },
    health: { level: health.level }, lastDataDay: last.lastDay,
    ...(google ? { google } : {}),
    ...(competitors ? { competitors } : {}),
  };
}
