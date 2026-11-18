/** DB seeding helpers shared by the M1 «cards» tests. Import AFTER `useTestEnv()` and the `@/lib/db` dynamic import. */
import { sql } from "drizzle-orm";

type Biz = "polar" | "homestory";

export async function seedUsers() {
  const dbm = await import("@/lib/db"); const auth = await import("@/lib/auth");
  const mk = async (email: string, role: "owner" | "manager" | "staff" | "viewer", job: "owner" | "manager" | "smm" | "master", businesses: Biz[], flags?: Record<string, boolean>) => {
    const [u] = await dbm.db().insert(dbm.schema.users).values({ email, name: email, passwordHash: "x", role, job, businesses, ...(flags ? { flags } : {}) } as never).returning();
    return auth.sessionFromUser(u);
  };
  return {
    owner: await mk("o@t.l", "owner", "owner", ["polar", "homestory"]),
    mgrPolar: await mk("mp@t.l", "manager", "manager", ["polar"]),
    mgrHs: await mk("mh@t.l", "manager", "manager", ["homestory"]),
    smm: await mk("s@t.l", "staff", "smm", ["polar"]),
  };
}

/** One day of a Meta campaign as the API sync writes it: an ad-level row of `ads_stats_daily` (`spend` in euros) and the campaign name in `ads_objects`. */
export async function apiRow(date: string, business: Biz, id: string, o: { name?: string; spend: number; impressions?: number; clicks?: number; leads?: number }) {
  const { db } = await import("@/lib/db");
  await db().execute(sql`insert into ads_objects (platform, account_id, level, external_id, campaign_external_id, business, name)
    values ('meta', 'act_t', 'campaign', ${id}, ${id}, ${business}, ${o.name ?? id}) on conflict (platform, external_id, level) do update set name = excluded.name, business = excluded.business`);
  await db().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency, impressions, clicks, leads, platform_results)
    values ('meta', 'act_t', 'ad', ${`${id}:ad`}, ${id}, ${business}, ${date}, 'api', ${Math.round(o.spend * 100)}, 'EUR', ${o.impressions ?? 1000}, ${o.clicks ?? 10}, ${o.leads ?? 0}, ${o.leads ?? 0})
    on conflict (platform, level, object_external_id, date, source) do update set spend_cents = excluded.spend_cents, impressions = excluded.impressions, clicks = excluded.clicks, leads = excluded.leads`);
}

/** Ad-level file rows. */
export async function adRows(rows: { date: string; business: Biz | null; campaignId: string; campaignName?: string; adsetId?: string | null; adId: string; spendCents: number; impressions?: number; clicks?: number; leads?: number; frequency?: number | null }[]) {
  const ads = await import("@/lib/ads");
  for (const r of rows) {
    await ads.importAdRows([{ date: r.date, campaignId: r.campaignId, campaignName: r.campaignName ?? r.campaignId, adsetId: r.adsetId ?? null, adId: r.adId, adName: r.adId, creativeName: null, spendCents: r.spendCents, impressions: r.impressions ?? 1000, reach: 800, clicks: r.clicks ?? 10, purchases: 0, purchaseValueCents: 0, leads: r.leads ?? 0, frequency: r.frequency ?? null, currency: "EUR" }], { business: r.business });
  }
}

/** A contact with a deal. `at` = Riga day (noon) of creation. */
export async function mkDeal(business: Biz, o: { source?: string | null; campaign?: string | null; at: string; contactId?: string; name?: string }) {
  const { db, schema } = await import("@/lib/db");
  let contactId = o.contactId;
  if (!contactId) {
    const [c] = await db().insert(schema.contacts).values({ name: o.name ?? `c${Math.random()}`, businesses: [business], createdAt: new Date(`${o.at}T10:00:00Z`) } as never).returning();
    contactId = c.id;
  }
  const [deal] = await db().insert(schema.deals).values({ business, contactId, title: "d", stage: "new", source: (o.source ?? null) as never, campaign: o.campaign ?? null, createdAt: new Date(`${o.at}T10:00:00Z`) }).returning();
  return { contactId, deal };
}

export async function mkPayment(business: Biz, contactId: string, amount: number, at: string, o: { kind?: string; invoiceId?: string } = {}) {
  const { db, schema } = await import("@/lib/db");
  await db().insert(schema.payments).values({ business, contactId, amount: String(amount), kind: o.kind ?? "payment", paidAt: new Date(`${at}T10:00:00Z`), invoiceId: o.invoiceId ?? null } as never);
}

export async function setTargets(owner: import("@/lib/auth").Session, business: Biz, v: Partial<{ cplCents: number | null; monthlyBudgetCents: number | null; dailyCapCents: number | null; avgCheckCents: number | null; marginPct: number | null; costPerResultCents: number | null; measureCostCents: number | null }>, asOf = "2026-11-01") {
  const targets = await import("@/lib/marketing/targets");
  await targets.saveTargets(owner, business, { cplCents: null, costPerResultCents: null, monthlyBudgetCents: null, dailyCapCents: null, avgCheckCents: null, marginPct: null, measureCostCents: null, ...v }, asOf);
}

export const dayAgo = (today: string, n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
