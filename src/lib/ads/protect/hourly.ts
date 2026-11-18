/**
 * Hourly data of the protection (M4-1): `adsSync.meta.hourly` / `adsSync.google.hourly` write campaign × hour rows of yesterday and today
 * (the cabinet day), only while the protection is on (`ads.protection`). Kept 14 days. The sweep reads them; it never calls an API.
 */
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AdAccount, AdPlatform, Business } from "@/lib/db/schema";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { ProviderHourly } from "../providers/types";

export const HOURLY_DAYS = 14;

export async function hourlyEnabled(): Promise<boolean> {
  return (await loadFeatureFlags())["ads.protection"] === true;
}

export async function storeHourly(a: Pick<AdAccount, "platform" | "externalId">, rows: ProviderHourly[], business: Map<string, Business | null>, now = new Date()): Promise<number> {
  const t = schema.adsStatsHourly;
  let n = 0;
  for (let i = 0; i < rows.length; i += 300) {
    const part = rows.slice(i, i + 300).map((r) => ({
      platform: a.platform, accountId: a.externalId, campaignExternalId: r.campaignExternalId, business: business.get(r.campaignExternalId) ?? null,
      date: r.date, hour: r.hour, currency: r.currency, spendCents: r.spendCents, impressions: r.impressions, clicks: r.clicks,
      conversions: r.conversions ?? null, invalidClicks: r.invalidClicks ?? null, syncedAt: now,
    }));
    if (!part.length) continue;
    await db().insert(t).values(part).onConflictDoUpdate({
      target: [t.platform, t.campaignExternalId, t.date, t.hour],
      set: { spendCents: sql`excluded.spend_cents`, impressions: sql`excluded.impressions`, clicks: sql`excluded.clicks`, conversions: sql`excluded.conversions`, invalidClicks: sql`excluded.invalid_clicks`, currency: sql`excluded.currency`, syncedAt: sql`excluded.synced_at` },
    });
    n += part.length;
  }
  return n;
}

export async function pruneHourly(now = new Date()): Promise<number> {
  const cut = new Date(now.getTime() - HOURLY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const r = await db().delete(schema.adsStatsHourly).where(lt(schema.adsStatsHourly.date, cut)).returning({ id: schema.adsStatsHourly.id });
  return r.length;
}

/** `syncedAt` (ms): when the row was last written by the hourly sync — the sweep trusts an hour only after it matured (M4 review). */
export type HourRow = { date: string; hour: number; spendCents: number; clicks: number; impressions: number; invalidClicks: number | null; conversions: number | null; syncedAt?: number };
export async function hourlyRows(platform: AdPlatform, campaigns: string[], fromDay: string): Promise<Map<string, HourRow[]>> {
  const out = new Map<string, HourRow[]>();
  if (!campaigns.length) return out;
  const t = schema.adsStatsHourly;
  const rows = await db().select().from(t).where(and(eq(t.platform, platform), inArray(t.campaignExternalId, campaigns), gte(t.date, fromDay))).orderBy(t.date, t.hour);
  for (const r of rows) {
    const list = out.get(r.campaignExternalId) ?? [];
    list.push({ date: String(r.date), hour: r.hour, spendCents: r.spendCents, clicks: r.clicks, impressions: r.impressions, invalidClicks: r.invalidClicks, conversions: r.conversions, syncedAt: r.syncedAt.getTime() });
    out.set(r.campaignExternalId, list);
  }
  return out;
}

/** Hours of the cabinet day as a sortable key. */
export const hourKey = (date: string, hour: number) => `${date}T${String(hour).padStart(2, "0")}`;
