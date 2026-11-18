/** Input of the tracking rules G8 / G13 / G14 (M6-6) for one business; campaign days come from `ads/repo` (already loaded by the caller). */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { CampaignDay } from "../ads/repo";
import { TZ } from "../time";
import { dayShift } from "../marketing/period";
import type { TrackingRuleInput } from "../marketing/rules/tracking";

const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);

export async function loadTrackingRuleInput(business: Business, today: string, campDays: CampaignDay[]): Promise<TrackingRuleInput> {
  const from28 = dayShift(today, -28), from14 = dayShift(today, -14);
  const LA = schema.leadAttribution, T = schema.touchpoints;
  const day = sql<string>`((${LA.leadAt}) at time zone 'Europe/Riga')::date::text`;
  const [sites, leadDays, last14, touches] = await Promise.all([
    db().select({ n: sql<number>`count(*)::int` }).from(schema.trackingSites).where(and(eq(schema.trackingSites.business, business), eq(schema.trackingSites.active, true))),
    db().select({ day, n: sql<number>`count(*)::int` }).from(LA).where(and(eq(LA.business, business), eq(LA.spam, false), gte(LA.leadAt, dayStart(from28)), lt(LA.leadAt, dayStart(today)))).groupBy(day),
    db().select({ leads: sql<number>`count(*)::int`, unattributed: sql<number>`count(*) filter (where ${LA.method} = 'unknown')::int` }).from(LA).where(and(eq(LA.business, business), eq(LA.spam, false), gte(LA.leadAt, dayStart(from14)), lt(LA.leadAt, dayStart(today)))),
    db().select({ campaignId: T.campaignId, n: sql<number>`count(*)::int` }).from(T).where(and(eq(T.business, business), gte(T.occurredAt, dayStart(from14)), sql`${T.campaignId} is not null`)).groupBy(T.campaignId),
  ]);
  const leadsByCampaign = await db().select({ campaignId: LA.campaignId, n: sql<number>`count(*)::int` }).from(LA).where(and(eq(LA.business, business), eq(LA.spam, false), gte(LA.leadAt, dayStart(from14)), sql`${LA.campaignId} is not null`)).groupBy(LA.campaignId);
  const clicksByDay = new Map<string, number>();
  const camps = new Map<string, TrackingRuleInput["campaigns"][number]>();
  for (const r of campDays) {
    clicksByDay.set(r.date, (clicksByDay.get(r.date) ?? 0) + r.clicks);
    if (r.date < from14) continue;
    const k = `${r.platform}:${r.campaignId}`;
    const c = camps.get(k) ?? { platform: r.platform === "google" ? "google" : "meta", id: r.campaignId, name: r.campaignName, clicks14: 0, spend14Cents: 0, touches14: 0, leads14: 0 };
    c.clicks14 += r.clicks; c.spend14Cents += r.spendCents; camps.set(k, c);
  }
  const t = new Map(touches.map((x) => [x.campaignId, x.n])), l = new Map(leadsByCampaign.map((x) => [x.campaignId, x.n]));
  for (const c of camps.values()) { c.touches14 = t.get(c.id) ?? 0; c.leads14 = l.get(c.id) ?? 0; }
  const leadMap = new Map(leadDays.map((r) => [r.day, r.n]));
  const days: TrackingRuleInput["days"] = [];
  for (let d = from28; d < today; d = dayShift(d, 1)) days.push({ date: d, clicks: clicksByDay.get(d) ?? 0, crmLeads: leadMap.get(d) ?? 0 });
  return { sitesActive: sites[0]?.n ?? 0, days, last14: { leads: last14[0]?.leads ?? 0, unattributed: last14[0]?.unattributed ?? 0 }, campaigns: [...camps.values()] };
}
