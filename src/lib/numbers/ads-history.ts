/**
 * История рекламы для backtest (`ads_stats_daily` до 12 месяцев + заявки CRM по кампаниям + цели цены заявки по датам + подтверждения
 * трекинга). Сырые читатели рекламы разрешены только слою `lib/numbers` (граница чисел, 03-spec §5.1), поэтому загрузка живёт здесь;
 * расчёт и кэш — `lib/ads/backtest`.
 */
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { dayShift } from "../marketing/period";
import { TZ, ymd } from "../time";
import { adsCampaignDays, loadAdRows } from "../ads/repo";
import type { HistAd, HistCampaign, History } from "../ads/backtest/engine";

export const HISTORY_DAYS = 365;
const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);

export async function loadHistory(business: Business, today: string, days = HISTORY_DAYS): Promise<History> {
  const from = dayShift(today, -days), to = dayShift(today, -1);
  const scope = { biz: [business], unassigned: false };
  const D = schema.deals;
  const day = sql<string>`((${D.createdAt}) at time zone 'Europe/Riga')::date::text`;
  const [campDays, crm, targetRows, confirmations] = await Promise.all([
    adsCampaignDays(scope, from, to),
    db().select({ campaign: D.campaign, source: D.source, day, n: sql<number>`count(*)::int` }).from(D)
      .where(and(eq(D.business, business), sql`${D.campaign} is not null`, gte(D.createdAt, dayStart(from)), lt(D.createdAt, dayStart(dayShift(to, 1))))).groupBy(D.campaign, D.source, day),
    db().select({ from: schema.marketingTargets.validFrom, cents: schema.marketingTargets.targetCents }).from(schema.marketingTargets)
      .where(and(eq(schema.marketingTargets.business, business), eq(schema.marketingTargets.metric, "cpl" as never), sql`${schema.marketingTargets.platform} is null`)).orderBy(asc(schema.marketingTargets.validFrom)),
    db().select().from(schema.marketingTrackingConfirmations).where(and(eq(schema.marketingTrackingConfirmations.business, business), eq(schema.marketingTrackingConfirmations.confirmed, true))),
  ]);
  // объявления Meta: помесячно (лимит строк репозитория)
  const adRows: Awaited<ReturnType<typeof loadAdRows>> = [];
  for (let a = from; a <= to; a = dayShift(a, 31)) adRows.push(...(await loadAdRows(scope, a, dayShift(a, 30) < to ? dayShift(a, 30) : to, { counted: true })));

  const camps = new Map<string, HistCampaign>();
  for (const r of campDays) {
    const key = `${r.platform}:${r.campaignId}`;
    const c = camps.get(key) ?? { platform: (r.platform === "google" ? "google" : "meta") as "meta" | "google", id: r.campaignId, name: r.campaignName, days: [], crmLeads: [], confirmedFrom: null, deterministicFrom: null };
    c.days.push({ date: r.date, spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads });
    camps.set(key, c);
  }
  const byName = new Map<string, HistCampaign[]>();
  for (const c of camps.values()) byName.set(norm(c.name), [...(byName.get(norm(c.name)) ?? []), c]);
  for (const r of crm) {
    for (const c of byName.get(norm(r.campaign)) ?? []) {
      const slot = c.crmLeads.find((x) => x.date === r.day);
      if (slot) slot.n += r.n; else c.crmLeads.push({ date: r.day, n: r.n });
      if (r.source === "meta_lead" && (!c.deterministicFrom || r.day < c.deterministicFrom)) c.deterministicFrom = r.day;
    }
  }
  for (const k of confirmations) { const c = camps.get(`${k.platform}:${k.campaignId}`); if (c) c.confirmedFrom = ymd(k.setAt); }

  const ads = new Map<string, HistAd>();
  for (const r of adRows) {
    if (!r.adId) continue;
    const a = ads.get(r.adId) ?? { adId: r.adId, adName: r.adName || r.adId, adsetId: r.adsetId ?? null, campaignId: r.campaignId, days: [] };
    a.days.push({ date: r.date, spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks, leads: r.leads });
    ads.set(r.adId, a);
  }
  const all = [...campDays.map((r) => r.date), ...adRows.map((r) => r.date)].sort();
  return {
    business, campaigns: [...camps.values()], ads: [...ads.values()],
    targets: targetRows.map((t) => ({ from: t.from, cents: t.cents })),
    firstDataDay: all[0] ?? null, lastDataDay: all.at(-1) ?? null,
  };
}

