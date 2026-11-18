/**
 * M4-2 click log (`11` §3.3): no IP before the signed LIA (only gclid/UTM/path/time), after it the IP is encrypted and emptied after
 * 30 days (an incident keeps it 90), rows go after 90 days; the public endpoint wants the flag, the site signature and obeys a rate limit;
 * IPs are masked for non-owners; own (whitelisted) IPs never count.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db"), HI: typeof import("@/lib/ads/protect/hits"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const OWNER = "00000000-0000-4000-8000-0000000000a1";
const DAY = 86_400_000;

beforeAll(async () => { dbm = await import("@/lib/db"); HI = await import("@/lib/ads/protect/hits"); F = await import("@/lib/auth/flags"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); HI.resetPreAuth(); process.env.SITE_HIT_KEYS = "polar:polar-site-key-0123456789,homestory:hs-site-key-0123456789abc"; });

const url = "https://polar.lv/ledus?gclid=Cj0KCQ-test&utm_source=google&utm_campaign=prc_google_search&x=1";

describe("record", () => {
  it("before the LIA: only gclid / UTM / path / time — no IP, no UA, no referrer", async () => {
    const h = await HI.recordHit({ business: "polar", url, ip: "85.254.10.17", ua: "Mozilla/5.0 Chrome/120", referrer: "https://www.google.com/" });
    expect(h).toMatchObject({ gclid: "Cj0KCQ-test", path: "/ledus", ipCipher: null, ipHash: null, ipPrefix: null, uaFamily: null, referrerDomain: null });
    expect(h.utm).toEqual({ utm_source: "google", utm_campaign: "prc_google_search" });
  });
  it("after the LIA: the IP is encrypted (never in clear), with a /24 prefix and a salted hash", async () => {
    await HI.setLia(OWNER, true, "LIA-2026-11");
    const h = await HI.recordHit({ business: "polar", url, ip: "85.254.10.17", ua: "Mozilla/5.0 Chrome/120", referrer: "https://www.google.com/x" });
    expect(h.ipCipher).toBeTruthy();
    expect(h.ipCipher).not.toContain("85.254.10.17");
    expect(HI.revealIp(h)).toBe("85.254.10.17");
    expect(h.ipPrefix).toBe("85.254.10.0/24");
    expect(h.ipHash).toHaveLength(32);
    expect(h).toMatchObject({ uaFamily: "chrome", referrerDomain: "www.google.com", ipVersion: 4 });
    const raw = await D().execute(sql`select * from site_hits`);
    expect(JSON.stringify(raw)).not.toContain("85.254.10.17");
  });
  it("time on page only with consent; bots are flagged", async () => {
    await HI.setLia(OWNER, true, "v1");
    const a = await HI.recordHit({ business: "polar", url, engagedMs: 2000, consent: false });
    const b = await HI.recordHit({ business: "polar", url, engagedMs: 2000, consent: true, ua: "Googlebot/2.1" });
    expect(a.engagedMs).toBeNull();
    expect(b.engagedMs).toBe(2000);
    expect(b.isBotUa).toBe(true);
  });
  it("an own office IP (whitelist) is marked and never counted", async () => {
    await HI.setLia(OWNER, true, "v1");
    await D().insert(dbm.schema.adsWhitelists).values({ business: "polar", kind: "cidr", value: "85.254.10.0/24" });
    const h = await HI.recordHit({ business: "polar", url, ip: "85.254.10.17" });
    expect(h.whitelisted).toBe(true);
  });
  it("IPv6: /48 prefix for aggregates, the exclusion width is /64, a mask for non-owners", () => {
    expect(HI.parseIp("2001:db8:aa:bb:1:2:3:4")).toMatchObject({ v: 6, prefix: "2001:db8:aa::/48", cidr: "2001:db8:aa:bb::/64" });
    expect(HI.maskIp("85.254.10.17")).toBe("85.254.10.x");
    expect(HI.maskIp("2001:db8:aa:bb::1")).toBe("2001:db8:aa::x");
    expect(HI.isAllowedExclusion("85.254.10.17/32")).toBe(true);
    expect(HI.isAllowedExclusion("85.254.10.0/24")).toBe(false);
    expect(HI.isAllowedExclusion("2001:db8:aa:bb::/64")).toBe(true);
    expect(HI.isAllowedExclusion("2001:db8:aa::/48")).toBe(false);
  });
});

describe("retention", () => {
  it("raw IP emptied after 30 days, an incident keeps it 90, rows go after 90 days", async () => {
    await HI.setLia(OWNER, true, "v1");
    const now = new Date();
    const old = await HI.recordHit({ business: "polar", url, ip: "1.2.3.4", at: new Date(now.getTime() - 31 * DAY) });
    const held = await HI.recordHit({ business: "polar", url, ip: "5.6.7.8", at: new Date(now.getTime() - 31 * DAY) });
    const fresh = await HI.recordHit({ business: "polar", url, ip: "9.9.9.9", at: new Date(now.getTime() - 2 * DAY) });
    const ancient = await HI.recordHit({ business: "polar", url, ip: "4.4.4.4", at: new Date(now.getTime() - 91 * DAY) });
    await HI.holdIncident("polar", "00000000-0000-4000-8000-00000000aaaa", [held.ipHash!], new Date(now.getTime() - 32 * DAY), new Date(now.getTime() - 30 * DAY), false, now);
    const r = await HI.pruneHits(now);
    expect(r.ipCleared).toBe(2); // the 31-day row and the 91-day row (deleted right after)
    expect(r.deleted).toBe(1);
    const rows = await D().select().from(dbm.schema.siteHits);
    const by = (id: number) => rows.find((x) => x.id === id);
    expect(by(old.id)!.ipCipher).toBeNull();
    expect(by(old.id)!.gclid).toBe("Cj0KCQ-test"); // the row stays (gclid, prefix, hash) until day 90
    expect(by(held.id)!.ipCipher).not.toBeNull();
    expect(by(held.id)!.holdUntil!.getTime()).toBeGreaterThan(now.getTime() + 89 * DAY);
    expect(by(fresh.id)!.ipCipher).not.toBeNull();
    expect(by(ancient.id)).toBeUndefined();
  });
  it("withdrawing the LIA stops IP collection at once", async () => {
    await HI.setLia(OWNER, true, "v1");
    await HI.setLia(OWNER, false, "v1");
    expect((await HI.recordHit({ business: "polar", url, ip: "1.2.3.4" })).ipCipher).toBeNull();
  });
});

describe("POST /api/t/hit", () => {
  const post = async (body: unknown, o: { key?: string; t?: number } = {}) => {
    const { POST } = await import("@/app/api/t/hit/route");
    const raw = JSON.stringify(body);
    const sig = HI.signHit(o.key ?? "polar-site-key-0123456789", o.t ?? Math.floor(Date.now() / 1000), raw);
    return POST(new Request("https://panel.test/api/t/hit", { method: "POST", body: raw, headers: { "x-gp-signature": sig, "content-type": "application/json" } }));
  };
  it("closed while the flag is off", async () => {
    expect((await post({ business: "polar", url })).status).toBe(404);
  });
  it("signature: wrong key, old timestamp → 401; right → 202 and a row", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    expect((await post({ business: "polar", url }, { key: "wrong-key-0123456789abcdef" })).status).toBe(401);
    expect((await post({ business: "polar", url }, { t: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    expect((await post({ business: "polar", url, ip: "1.2.3.4" })).status).toBe(202);
    const rows = await D().select().from(dbm.schema.siteHits).where(eq(dbm.schema.siteHits.business, "polar"));
    expect(rows).toHaveLength(1);
    expect(rows[0].ipCipher).toBeNull(); // no LIA yet
  });
  it("no site key configured → 503", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    process.env.SITE_HIT_KEYS = "";
    expect((await post({ business: "polar", url })).status).toBe(503);
  });
  it("rate limit per business", async () => {
    await F.setFeatureFlag("ads.site_hits", true);
    const { hitRate } = await import("@/lib/links/rate-limit");
    for (let i = 0; i < 600; i++) await hitRate("pub:hit:polar", { max: 600, windowMs: 60_000 });
    expect((await post({ business: "polar", url })).status).toBe(429);
  });
});
