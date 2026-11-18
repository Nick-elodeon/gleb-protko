/**
 * Shared setup of the M4 protection tests: the M3 cabinet (fake Meta Graph with state, `tests/ads-actions-setup.ts`), the protection flags,
 * 30 days of ordinary daily stats of the Polar campaign `c1` (20 €/day CBO), 14 days of ordinary hourly rows (daytime only) and, on demand,
 * an attack in the last 24 complete hours (night clicks, spike, overspend, CPM). CPL target 8 €, tracking confirmed, 28 days of deals
 * (one a day, up to two days before NOW) → «трекинг зелёный 14 дней». Nothing reaches a real network.
 */
import { setupActions } from "./ads-actions-setup";

/** 15:30 Riga: 15 complete hours of the Meta day (delay 1 h). */
export const NOW = new Date("2026-11-17T13:30:00Z");
export const H = 3_600_000, DAY = 86_400_000;

export type ProtectOpts = { attack?: boolean; calibrating?: boolean; mode?: "alert" | "propose" | "auto"; level?: number; green?: boolean; flags?: boolean; learning?: boolean };

export async function setupProtect(o: ProtectOpts = {}) {
  const { db, schema } = await import("@/lib/db");
  const { completeHours } = await import("@/lib/ads/protect/sweep");
  const r = await setupActions({ ceilingCents: 10_000 });
  const { setFeatureFlag } = await import("@/lib/auth/flags");
  if (o.flags !== false) await setFeatureFlag("ads.protection", true);
  await db().insert(schema.marketingTargets).values({ business: "polar", metric: "cpl", targetCents: 800, validFrom: "2026-01-01" });
  await db().insert(schema.marketingTrackingConfirmations).values({ business: "polar", platform: "meta", campaignId: "c1", confirmed: true });
  if (o.learning) await db().update(schema.adsObjects).set({ learningState: "learning" }).where((await import("drizzle-orm")).eq(schema.adsObjects.externalId, "s1"));
  // daily history of c1 (ad a1): 15 € / 25 clicks / 400 impressions a day
  const today = "2026-11-17";
  const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * DAY).toISOString().slice(0, 10);
  await db().insert(schema.adsStatsDaily).values(Array.from({ length: 30 }, (_, i) => ({
    platform: "meta" as const, accountId: "act_111", level: "ad" as const, objectExternalId: "a1", campaignExternalId: "c1", business: "polar" as const, date: day(i + 1),
    spendCents: 1500, clicks: 25, impressions: 400, currency: "EUR",
  })));
  // hourly: 14 days, daytime only (2 clicks / hour 09–20), then the last 24 complete hours ordinary or an attack
  const all = completeHours(NOW, "Europe/Riga", "meta", 24 * 14);
  const last24 = new Set(all.slice(-24).map((k) => `${k.date}T${k.hour}`));
  const rows = all.map((k) => {
    const attack = o.attack && last24.has(`${k.date}T${k.hour}`);
    const clicks = attack ? (k.hour < 6 ? 15 : 3) : k.hour >= 9 && k.hour <= 20 ? 2 : 0;
    const spend = attack ? (k.hour < 6 ? 300 : 250) : clicks * 60;
    return { platform: "meta" as const, accountId: "act_111", campaignExternalId: "c1", business: "polar" as const, date: k.date, hour: k.hour, spendCents: spend, impressions: attack ? 20 : clicks * 16, clicks };
  });
  await db().insert(schema.adsStatsHourly).values(rows);
  // deals: one a day with the campaign name, up to two days before NOW (green tracking, 0 leads in the last 24 h)
  if (o.green !== false) {
    const [c] = await db().insert(schema.contacts).values({ name: "Клиент", businesses: ["polar"] } as never).returning();
    await db().insert(schema.deals).values(Array.from({ length: 28 }, (_, i) => ({ business: "polar" as const, contactId: c.id, title: `Лид ${i}`, stage: "new", campaign: "obj c1", source: "web", createdAt: new Date(NOW.getTime() - (i + 2) * DAY) })) as never);
  }
  const { ensureBusinessSettings } = await import("@/lib/ads/protect/settings");
  const biz = await ensureBusinessSettings("polar", NOW);
  if (!o.calibrating) await db().update(schema.adsProtectionSettings).set({ calibrationUntil: new Date(NOW.getTime() - DAY) }).where((await import("drizzle-orm")).eq(schema.adsProtectionSettings.id, biz.id));
  if (o.mode && o.mode !== "alert") await db().insert(schema.adsProtectionSettings).values({ business: "polar", scope: "campaign", platform: "meta", objectExternalId: "c1", mode: o.mode, autopauseHours: 4 });
  if (o.level) {
    const { updateRule } = await import("@/lib/engine/registry");
    await import("@/lib/ads/protect/rules");
    await updateRule("ads.protect.pause", { level: o.level });
  }
  return r;
}
