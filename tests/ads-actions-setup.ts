/**
 * Shared setup of the M3 action tests: users, a connected Meta cabinet (fake Graph), objects whose fingerprints match the stateful
 * fake server (tests/fixtures/ads/meta-mut.ts), flags. Nothing reaches a real network.
 */
import { sql } from "drizzle-orm";
import type { Session } from "@/lib/auth";
import { metaMutServer, type Obj } from "./fixtures/ads/meta-mut";
import { connectedCabinets, useMeta, OWNER_ID } from "./meta-setup";

export { OWNER_ID };
export const MGR_APPROVER = "00000000-0000-4000-8000-0000000000c1"; // Polar manager, approves up to 300 €
export const MGR_AUTHOR = "00000000-0000-4000-8000-0000000000c2";   // Polar manager, no approve flag
export const MGR_HS = "00000000-0000-4000-8000-0000000000c3";       // HomeStory manager with approve

export const OBJECTS: Obj[] = [
  { id: "c1", level: "campaign", status: "ACTIVE", daily_budget: "2000", bid_strategy: "LOWEST_COST_WITHOUT_CAP" },
  { id: "s1", level: "adset", status: "ACTIVE", optimization_goal: "LEAD_GENERATION", targeting: { geo_locations: { countries: ["LV"] } } },
  { id: "a1", level: "ad", status: "ACTIVE", creative: { id: "cr1" } },
  { id: "c2", level: "campaign", status: "ACTIVE", bid_strategy: "LOWEST_COST_WITHOUT_CAP" },
  { id: "s2", level: "adset", status: "ACTIVE", daily_budget: "1500", optimization_goal: "LEAD_GENERATION", targeting: {} },
];

export async function fp(o: Obj): Promise<string> {
  const m = await import("@/lib/ads/providers/meta");
  const { metaBudgetInfo } = await import("@/lib/ads/budget");
  if (o.level === "ad") return m.adFingerprint(o);
  const b = metaBudgetInfo(o.level, o, false);
  return o.level === "campaign" ? m.campaignFingerprint(o, b.dailyCents, b.lifetimeCents) : m.adsetFingerprint(o, b.dailyCents, b.lifetimeCents);
}

export const sess = (userId: string, role: Session["role"], businesses: ("polar" | "homestory")[], o: { approve?: boolean; limit?: number | null } = {}): Session =>
  ({ userId, role, name: role, job: role === "owner" ? "owner" : "manager", businesses, flags: { finance: role === "owner", health: false, export: false, approve: role === "owner" || !!o.approve }, approveLimitCents: o.limit ?? null, features: {} }) as unknown as Session;
export const owner = () => sess(OWNER_ID, "owner", ["polar", "homestory"]);
export const approver = () => sess(MGR_APPROVER, "manager", ["polar"], { approve: true, limit: 30_000 });
export const author = () => sess(MGR_AUTHOR, "manager", ["polar"]);
export const hsManager = () => sess(MGR_HS, "manager", ["homestory"], { approve: true, limit: 100_000 });

/** Users, cabinet act_111 (EUR, Riga), objects, flags; returns the fake server and the ids of `ads_objects`. */
export async function setupActions(o: { mode?: "off" | "test" | "live"; isTest?: boolean; flags?: boolean; ceilingCents?: number | null; objects?: Obj[] } = {}) {
  const { db, schema } = await import("@/lib/db");
  await useMeta();
  await connectedCabinets();
  await db().insert(schema.users).values([
    { id: MGR_APPROVER, email: "ap@test.local", name: "Анна", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"], canApprove: true, approveLimitCents: 30_000 },
    { id: MGR_AUTHOR, email: "au@test.local", name: "Пётр", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"] },
    { id: MGR_HS, email: "hs@test.local", name: "Ира", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"], canApprove: true, approveLimitCents: 100_000 },
  ]).onConflictDoNothing();
  const server = metaMutServer(o.objects ?? OBJECTS);
  const http = await import("@/lib/integrations/http");
  http.setMetaFetch(server.fetch);
  await db().update(schema.adAccounts).set({ mutationsMode: o.mode ?? "live", isTest: o.isTest ?? true, defaultBusiness: null }).where(sql`external_id = 'act_111'`);
  const objs = o.objects ?? OBJECTS;
  const rows = [];
  for (const x of objs) {
    const b = x.level === "ad" ? null : Number(x.daily_budget ?? NaN);
    const camp = x.level === "campaign" ? x.id : x.id.startsWith("s1") || x.id === "a1" ? "c1" : x.id.endsWith("2") ? "c2" : "c1";
    rows.push({
      platform: "meta" as const, accountId: "act_111", level: x.level, externalId: x.id, campaignExternalId: camp,
      parentExternalId: x.level === "campaign" ? null : x.level === "adset" ? camp : "s1",
      business: (camp === "c2" ? "homestory" : "polar") as "polar" | "homestory", bindingSource: "prefix" as const, name: `obj ${x.id}`, status: x.status,
      budgetDailyCents: Number.isFinite(b) ? (b as number) : null, budgetResource: x.level === "ad" ? "none" : Number.isFinite(b) ? x.level : x.level === "campaign" ? "adset" : "none",
      learningState: null, fingerprint: await fp(x), flags: {},
    });
  }
  const ins = await db().insert(schema.adsObjects).values(rows).returning();
  const id = (ext: string) => ins.find((r) => r.externalId === ext)!.id;
  if (o.ceilingCents !== null) {
    await db().insert(schema.marketingTargets).values({ business: "polar", metric: "budget", monthlyBudgetCents: 100_000, dailyCapCents: o.ceilingCents ?? 10_000, validFrom: "2026-01-01" });
    // П7 (S5): включить изменения в рекламе можно только при заданных потолках у обоих бизнесов
    await db().insert(schema.marketingTargets).values({ business: "homestory", metric: "budget", monthlyBudgetCents: 100_000, dailyCapCents: o.ceilingCents ?? 10_000, validFrom: "2026-01-01" });
  }
  // П9: setFeatureFlag now refuses ads.actions without ceilings (S5); tests that need the flag without them write it directly
  if (o.flags !== false) await forceFlag("ads.actions", true);
  return { server, id };
}

/** Test helper: write a feature flag without the ceilings check of `setFeatureFlag` (for tests that need the flag on without ceilings). */
export async function forceFlag(key: string, on: boolean): Promise<void> {
  const { db } = await import("@/lib/db");
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values ('features', null, ${JSON.stringify({ [key]: on })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = settings.value || excluded.value, updated_at = now()`);
  (await import("@/lib/auth/flags")).clearFeatureFlagCache();
}
