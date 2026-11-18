/** 13 P1-13: a USD cabinet is never added to EUR without a rate; ECB daily rate; weekend lookback; the owner's manual rate wins. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db"), fx: typeof import("@/lib/ads/fx"), repo: typeof import("@/lib/ads/repo");
const D = () => dbm.db();

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
<Cube><Cube time='2026-11-13'><Cube currency='USD' rate='1.0800'/><Cube currency='PLN' rate='4.2500'/></Cube>
<Cube time='2026-11-12'><Cube currency='USD' rate='1.0700'/><Cube currency='PLN' rate='4.2400'/></Cube></Cube></gesmes:Envelope>`;

beforeAll(async () => { dbm = await import("@/lib/db"); fx = await import("@/lib/ads/fx"); repo = await import("@/lib/ads/repo"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });
afterEach(() => { fx.setFxFetch(null); });

const useXml = (body = XML, status = 200) => fx.setFxFetch((async () => new Response(body, { status })) as unknown as typeof fetch);
const ALL = { biz: ["polar", "homestory"] as ("polar" | "homestory")[], unassigned: true };

async function usdRow(date: string, cents: number, business: "polar" | "homestory" | null = "polar") {
  await D().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency, impressions, clicks)
    values ('meta', 'act_222', 'ad', ${`ad-${date}`}, 'c9', ${business}, ${date}, 'api', ${cents}, 'USD', 1000, 10)`);
}

describe("ECB parsing and loading", () => {
  it("parses the daily and the 90-day file shape", () => {
    const days = fx.parseEcbXml(XML);
    expect(days).toEqual([{ day: "2026-11-13", rates: { USD: 1.08, PLN: 4.25 } }, { day: "2026-11-12", rates: { USD: 1.07, PLN: 4.24 } }]);
    expect(fx.parseEcbXml("<broken")).toEqual([]);
  });
  it("loads the rates; a second load is idempotent; a failed download says so in Russian", async () => {
    useXml();
    expect(await fx.syncEcbRates({ hist: true })).toEqual({ days: 2, rows: 4 });
    expect(await fx.syncEcbRates()).toEqual({ days: 2, rows: 4 });
    expect((await D().execute(sql`select count(*)::int as n from fx_daily`) as unknown as { n: number }[])[0].n).toBe(4);
    useXml("", 503);
    await expect(fx.syncEcbRates()).rejects.toThrow(/Курс ЕЦБ не загрузился/);
  });
  it("weekend and holidays take the latest earlier rate, at most 10 days back; EUR is always 1", async () => {
    useXml(); await fx.syncEcbRates();
    expect(await fx.rateFor("EUR", "2026-01-01")).toBe(1);
    expect(await fx.rateFor("USD", "2026-11-14")).toBe(1.08); // Saturday → Friday
    expect(await fx.rateFor("USD", "2026-11-12")).toBe(1.07);
    expect(await fx.rateFor("USD", "2026-11-11")).toBeNull();  // before the first rate
    expect(await fx.rateFor("USD", "2026-11-24")).toBeNull();  // more than 10 days after the last one
    expect(await fx.toEurCents(10_800, "usd", "2026-11-13")).toBe(10_000);
    expect(fx.convertCents(10_800, 1.08)).toBe(10_000);
  });
  it("the owner's manual rate wins and ECB never overwrites it; wrong input is refused", async () => {
    useXml();
    await fx.setManualRate({ currency: "usd", day: "2026-11-13", rate: 1.2, actor: { kind: "system" } });
    await fx.syncEcbRates();
    expect(await fx.rateFor("USD", "2026-11-13")).toBe(1.2);
    expect(await fx.rateFor("USD", "2026-11-12")).toBe(1.07);
    await expect(fx.setManualRate({ currency: "EUR", day: "2026-11-13", rate: 1, actor: { kind: "system" } })).rejects.toThrow();
    await expect(fx.setManualRate({ currency: "USD", day: "2026-11-13", rate: 0, actor: { kind: "system" } })).rejects.toThrow();
    const a = await D().execute(sql`select count(*)::int as n from audit_log where entity_type = 'fx_rate'`) as unknown as { n: number }[];
    expect(a[0].n).toBe(1);
  });
});

describe("the view: a USD cabinet does not add up with EUR without a rate", () => {
  it("no rate → out of the sums, flagged «нужен курс USD»; with a rate → converted by the daily rate", async () => {
    await usdRow("2026-11-13", 10_800);
    await D().execute(sql`insert into ad_insights_daily (id, day, campaign_id, campaign_name, business, spend, impressions, clicks) values ('x', '2026-11-12', 'eur-c', 'eur', 'polar', 20, 500, 5)`);
    let t = await repo.adsTotals(ALL, "2026-11-10", "2026-11-14");
    expect(t.spendCents).toBe(2000); // only the EUR row; USD is NOT added as if it were euro
    expect(await repo.adsFxBlocked(ALL)).toEqual([{ currency: "USD", days: 1 }]);
    expect((await fx.missingRates()).map((r) => r.currency)).toEqual(["USD"]);

    useXml(); await fx.syncEcbRates();
    t = await repo.adsTotals(ALL, "2026-11-10", "2026-11-14");
    expect(t.spendCents).toBe(2000 + 10_000); // 108 USD / 1.08 = 100 EUR
    expect(await repo.adsFxBlocked(ALL)).toEqual([]);
    expect(await fx.missingRates()).toEqual([]);
    const v = await D().execute(sql`select spend_cents, currency, spend_native_cents, native_currency, fx_missing from ads_daily_v where native_currency = 'USD'`) as unknown as Record<string, unknown>[];
    expect(v[0]).toMatchObject({ spend_cents: 10_000, currency: "EUR", spend_native_cents: 10_800, native_currency: "USD", fx_missing: false });
  });
  it("accounts that need a rate are listed for the connection screen", async () => {
    await D().execute(sql`insert into ad_accounts (platform, external_id, name, currency, timezone, sync_enabled) values ('meta', 'act_222', 'HS', 'USD', 'America/Los_Angeles', true), ('meta', 'act_111', 'P', 'EUR', 'Europe/Riga', true)`);
    expect((await fx.accountsNeedingRate()).map((a) => a.accountId)).toEqual(["act_222"]);
  });
});
