/** Shared helpers of the M6 tests. Import AFTER `useTestEnv()`; every external call goes through a fake fetch (no network). */
import { sql } from "drizzle-orm";

export const ORIGIN = "https://polar-recovery-club.com";

export async function flags(on: Record<string, boolean>) {
  const f = await import("@/lib/auth/flags");
  for (const [k, v] of Object.entries(on)) await f.setFeatureFlag(k, v);
  f.clearFeatureFlagCache();
}

export async function mkSite(o: { business?: "polar" | "homestory"; active?: boolean; origin?: string } = {}) {
  const { db, schema } = await import("@/lib/db");
  const [s] = await db().insert(schema.trackingSites).values({
    business: o.business ?? "polar", domain: new URL(o.origin ?? ORIGIN).hostname, siteKey: `gpk_test${Math.random().toString(36).slice(2, 12)}`,
    allowedOrigins: [o.origin ?? ORIGIN], active: o.active ?? true,
  }).returning();
  return s;
}

let ipN = 1;
export function req(path: string, body: unknown, o: { origin?: string | null; ip?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", "user-agent": "Mozilla/5.0 test", "x-forwarded-for": o.ip ?? `10.0.0.${ipN++ % 250}`, ...(o.headers ?? {}) };
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return new Request(`https://panel.example${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

export const GRANTED = { ad_storage: "granted", analytics_storage: "granted", ad_user_data: "granted", ad_personalization: "granted", cmp_version: "cmp-1" };
export const DENIED = { ad_storage: "denied", analytics_storage: "denied", ad_user_data: "denied", ad_personalization: "denied" };

export function leadBody(site: { siteKey: string }, extra: Record<string, unknown> = {}) {
  return { k: site.siteKey, name: "Anna Test", phone: "+37120000001", email: "anna@example.com", consent_processing: true, t_ms: 9000, eid: crypto.randomUUID(), q: {}, ...extra };
}

/** A recording fake fetch: answers by a function, keeps every call (url, body). */
export function recorder(answer: (url: string, body: string) => Response | Promise<Response>) {
  const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const b = init?.body instanceof URLSearchParams ? init.body.toString() : typeof init?.body === "string" ? init.body : "";
    calls.push({ url, body: b, headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) });
    return answer(url, b);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}
export const ok = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });

export async function countRows(table: string): Promise<number> {
  const { db } = await import("@/lib/db");
  const r = (await db().execute(sql.raw(`select count(*)::int as n from ${table}`))) as unknown as { n: number }[];
  return r[0].n;
}

/** A contact with an attributed lead (Meta, click id) and its touch with a consent snapshot. */
export async function attributedLead(o: { business?: "polar" | "homestory"; platform?: "meta" | "google"; consent?: Record<string, string>; at?: Date; email?: string; phone?: string; utmCampaign?: string; landingPath?: string; leadKind?: string; clickIds?: Record<string, string>; adMatching?: boolean } = {}) {
  const { db, schema } = await import("@/lib/db");
  const business = o.business ?? "polar";
  const at = o.at ?? new Date();
  const [c] = await db().insert(schema.contacts).values({ name: "Lead Person", phone: o.phone ?? `+3712${Math.floor(1e6 + Math.random() * 8e6)}`, email: o.email ?? `p${Math.random().toString(36).slice(2, 8)}@example.com`, businesses: [business] } as never).returning();
  const host = business === "polar" ? ORIGIN : "https://homestory-riga.com";
  const [existing] = await db().select().from(schema.trackingSites).where(sql`${schema.trackingSites.business} = ${business} and ${schema.trackingSites.domain} = ${new URL(host).hostname}`);
  const site = existing ?? await mkSite({ business, origin: host });
  const platform = o.platform ?? "meta";
  const [t] = await db().insert(schema.touchpoints).values({
    business, siteId: site.id, contactId: c.id, occurredAt: new Date(at.getTime() - 3_600_000), kind: "form", platform, landingPath: o.landingPath ?? "/lv/session",
    utmSource: platform, utmMedium: platform === "meta" ? "paid_social" : "cpc", utmCampaign: o.utmCampaign ?? "prc_meta_book_riga_lv_intro_2611", campaignId: "1200001",
    clickIds: o.clickIds ?? (platform === "meta" ? { fbclid: "FbClickID_1" } : { gclid: "Gclid_ABC" }), consentSnapshot: (o.consent ?? GRANTED) as never,
  }).returning();
  const [la] = await db().insert(schema.leadAttribution).values({
    business, contactId: c.id, leadKind: (o.leadKind ?? "form") as never, sourceRef: `test:${c.id}`, leadAt: at, firstTouchId: t.id, lastTouchId: t.id,
    platform, campaignId: "1200001", method: "click_id", confidence: "high",
  }).returning();
  if (o.adMatching) await db().insert(schema.consentRecords).values({ contactId: c.id, purpose: "ad_matching", status: "granted", source: "form" });
  return { contact: c, touch: t, lead: la, site };
}

export async function destination(o: { business?: "polar" | "homestory"; platform: "meta" | "google"; mode?: "test" | "live"; actions?: Record<string, string> }) {
  const { db, schema } = await import("@/lib/db");
  const { saveCredential } = await import("@/lib/integrations/credentials");
  const secret = o.platform === "meta" ? "EAAtesttokenvaluexxxxxxxx1234" : (await import("./fixtures/google/fake")).saJson();
  const cred = await saveCredential({ provider: o.platform === "meta" ? "meta_capi" : "google_datamanager", business: o.business ?? "polar", authMode: o.platform === "meta" ? "system_user_token" : "service_account", secret, status: "active", actor: { kind: "system" } });
  const [d] = await db().insert(schema.conversionDestinations).values({
    business: o.business ?? "polar", platform: o.platform, externalAccountId: o.platform === "meta" ? "123456789" : "1234567890",
    actions: o.actions ?? (o.platform === "google" ? { lead: "111", booked: "222", attended: "333", paid: "444" } : {}), mode: o.mode ?? "test", testEventCode: o.platform === "meta" ? "TEST123" : null,
    credentialId: cred.id, testSince: new Date(Date.now() - 20 * 86_400_000),
  }).returning();
  return d;
}
