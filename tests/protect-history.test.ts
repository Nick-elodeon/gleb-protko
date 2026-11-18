/**
 * Приёмка M4-3 / M0-10: «сколько бы сработало» на истории 90 дней (калибровка на фикстурах). HomeStory Search ≈ 12,8 €/day with a CPL
 * target of 21 € and ≈ 0,6 leads a day: 90 ordinary days (including 1,6× overspend days and days without leads) give NO alarm and NO
 * autopause. A Polar-like campaign (30 €/day, CPL 8 €) with one attack day: exactly that day is caught.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { mkUsers } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), R: typeof import("@/lib/ads/protect/report");
const D = () => dbm.db();
const NOW = new Date("2026-11-17T10:00:00Z");
const day = (n: number) => new Date(Date.parse("2026-11-17T00:00:00Z") - n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => { dbm = await import("@/lib/db"); R = await import("@/lib/ads/protect/report"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await mkUsers(); });

/** Deterministic pseudo-random (LCG) and Poisson by inversion. */
function rng(seed: number) { let s = seed; return () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31); }
function poisson(r: () => number, l: number) { let k = 0, p = Math.exp(-l), c = p; const u = r(); while (u > c) { k++; p *= l / k; c += p; } return k; }

async function seed(o: { business: "polar" | "homestory"; campaign: string; budget: number; cpl: number; perDaySpend: number; clicks: number; leads: number; attack?: number }) {
  const { schema } = dbm;
  const r = rng(o.campaign.length * 7919);
  await D().insert(schema.adsObjects).values({ platform: "google", accountId: "1234567890", level: "campaign", externalId: o.campaign, campaignExternalId: o.campaign, business: o.business, name: `${o.business}_google_search`, status: "ENABLED", budgetDailyCents: o.budget, budgetResource: "campaign" });
  await D().insert(schema.marketingTargets).values({ business: o.business, metric: "cpl", targetCents: o.cpl, validFrom: "2026-01-01" });
  await D().insert(schema.marketingTrackingConfirmations).values({ business: o.business, platform: "google", campaignId: o.campaign, confirmed: true });
  const [c] = await D().insert(schema.contacts).values({ name: "K", businesses: [o.business] } as never).returning();
  for (let i = 1; i <= 120; i++) {
    const d = day(i);
    const attack = o.attack === i;
    // ordinary noise: ±25 % clicks, spend up to 1,6× on a demand day (Google may spend 2× a day), leads Poisson
    const clicks = attack ? 150 : Math.max(5, Math.round(o.clicks * (0.75 + r() * 0.5)));
    const spend = attack ? o.budget * 2 : Math.round(o.perDaySpend * (i % 11 === 0 ? 1.6 : 0.8 + r() * 0.4));
    const leads = attack ? 0 : poisson(r, o.leads);
    const night = attack ? 100 : Math.round(clicks * 0.05);
    await D().insert(schema.adsStatsDaily).values({ platform: "google", accountId: "1234567890", level: "campaign", objectExternalId: o.campaign, campaignExternalId: o.campaign, business: o.business, date: d, spendCents: spend, clicks, impressions: clicks * 18, invalidClicks: attack ? 60 : Math.round(clicks * 0.05), currency: "EUR" });
    await D().insert(schema.adsBreakdownsDaily).values([
      { platform: "google", accountId: "1234567890", objectExternalId: o.campaign, campaignExternalId: o.campaign, business: o.business, date: d, dimension: "hour", value: "02", clicks: night },
      { platform: "google", accountId: "1234567890", objectExternalId: o.campaign, campaignExternalId: o.campaign, business: o.business, date: d, dimension: "hour", value: "14", clicks: clicks - night },
    ]);
    if (leads) await D().insert(schema.deals).values(Array.from({ length: leads }, () => ({ business: o.business, contactId: c.id, title: "Лид", stage: "new", source: "web", createdAt: new Date(`${d}T12:00:00Z`) })) as never);
  }
}

describe("90-day replay", () => {
  it("HomeStory 12,8 €/day, CPL 21 €: zero alarms and zero autopauses on ordinary history", async () => {
    await seed({ business: "homestory", campaign: "777", budget: 1280, cpl: 2100, perDaySpend: 1280, clicks: 22, leads: 0.6 });
    const r = await R.replayHistory("homestory", 90, NOW);
    expect(r.days).toBe(90);
    expect(r.campaigns).toBe(1);
    expect(r.counts.alarm).toBe(0);
    expect(r.counts.autopause).toBe(0);
    // «0 заявок» happens on about half of the days and is never a sign by itself
    expect(r.counts.attention + r.counts.observe + 0).toBeGreaterThan(0);
    expect(r.notes.join(" ")).toMatch(/дневным данным/);
  });
  it("a Polar-like campaign with one attack day: exactly that day is caught", async () => {
    await seed({ business: "polar", campaign: "555", budget: 3000, cpl: 800, perDaySpend: 2500, clicks: 30, leads: 2.5, attack: 12 });
    const r = await R.replayHistory("polar", 90, NOW);
    const hard = r.events.filter((e) => e.level === "alarm" || e.level === "autopause");
    expect(hard.map((e) => e.date)).toEqual([day(12)]);
    expect(hard[0].signs).toEqual(expect.arrayContaining(["S1", "S4", "S8", "S9"]));
  });
});
