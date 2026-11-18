/**
 * Migration 0019 (M2 review) on a copy of the previous schema: 0000…0018 on an empty database, real rows of every money source, then 0019.
 * Data intact, new columns empty, new tables empty, `ads_daily_v` gives the same rows for Meta / files / old API; the only DROP is that view.
 * Ends with the full schema, so the next test file starts as usual.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { cpSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
let dir = "";
const VIEW_COLS = sql`source, date::text, business, platform, account_id, level, campaign_id, campaign_name, adset_id, ad_id, spend_cents, currency, impressions, clicks, leads, in_totals, in_detail, fx_missing`;

beforeAll(async () => {
  dbm = await import("@/lib/db");
  // a migrations folder that stops at 0018
  dir = mkdtempSync(join(tmpdir(), "mig0018-"));
  mkdirSync(join(dir, "meta"));
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { idx: number; tag: string }[] };
  const before = journal.entries.filter((e) => e.idx <= 18);
  expect(before.at(-1)!.tag).toBe("0018_m1_cards");
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ ...journal, entries: before }));
  for (const e of before) cpSync(`drizzle/${e.tag}.sql`, join(dir, `${e.tag}.sql`));
  await dbm.db().execute(sql`drop schema if exists drizzle cascade`);
  await dbm.db().execute(sql`drop schema public cascade`);
  await dbm.db().execute(sql`create schema public`);
  await migrate(dbm.db(), { migrationsFolder: dir });
});
afterAll(async () => { rmSync(dir, { recursive: true, force: true }); await resetDb(); await dbm.closeDb(); });

describe("0019 on the 0018 schema", () => {
  it("keeps every row, adds empty columns and tables, rebuilds only ads_daily_v with the same rows", async () => {
    expect((await rows(sql`select 1 from information_schema.tables where table_name = 'kw_keywords'`)).length).toBe(0);
    // data of M0/M1: the old Insights table, Meta API rows (ad + campaign level), a file row, a USD row with a rate, manual Google spend, a closed month
    await dbm.db().execute(sql`insert into ad_insights_daily (id, day, campaign_id, campaign_name, spend, impressions, clicks, leads, business) values ('i1', '2026-09-03', 'old1', 'PRC old', 12.34, 100, 5, 1, 'polar')`);
    await dbm.db().execute(sql`insert into ads_objects (platform, account_id, level, external_id, campaign_external_id, business, name) values ('meta', 'act_1', 'campaign', 'c1', 'c1', 'polar', 'prc_c1'), ('meta', 'act_1', 'ad', 'a1', 'c1', 'polar', 'ad 1')`);
    await dbm.db().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency, impressions, clicks, leads) values
      ('meta', 'act_1', 'ad', 'a1', 'c1', 'polar', '2026-10-05', 'api', 2500, 'EUR', 1000, 30, 2),
      ('meta', 'act_1', 'campaign', 'c1', 'c1', 'polar', '2026-10-05', 'api', 2500, 'EUR', 1000, 30, 2),
      ('meta', 'act_2', 'ad', 'u1', 'cu', 'homestory', '2026-10-05', 'api', 3000, 'USD', 500, 10, 0)`);
    await dbm.db().execute(sql`insert into fx_daily (currency, day, rate) values ('USD', '2026-10-05', 1.2)`);
    await dbm.db().execute(sql`insert into ads_ad_daily (date, account_id, campaign_id, ad_id, spend_cents, business) values ('2026-10-05', 'act_1', 'c1', 'a1', 2400, 'polar'), ('2026-10-06', 'act_1', 'c1', 'a1', 1100, 'polar')`);
    await dbm.db().execute(sql`insert into marketing_manual_spend (business, platform, period_from, period_to, spend_cents) values ('polar', 'google', '2026-10-01', '2026-10-07', 7000)`);
    await dbm.db().execute(sql`insert into month_closes (period, status) values ('2026-09', 'closed')`);
    const counts = async () => Object.fromEntries((await rows<{ t: string; n: number }>(sql`
      select 'insights' t, count(*)::int n from ad_insights_daily union all select 'stats', count(*)::int from ads_stats_daily union all select 'objects', count(*)::int from ads_objects
      union all select 'file', count(*)::int from ads_ad_daily union all select 'manual', count(*)::int from marketing_manual_spend union all select 'fx', count(*)::int from fx_daily union all select 'closes', count(*)::int from month_closes`)).map((r) => [r.t, r.n]));
    const c0 = await counts();
    const v0 = await rows(sql`select ${VIEW_COLS} from ads_daily_v order by source, date, platform, level, coalesce(ad_id, ''), campaign_id`);
    const sum0 = await rows(sql`select sum(spend_cents)::int s from ads_daily_v where in_totals`);
    expect(v0.length).toBeGreaterThan(0);

    await migrate(dbm.db(), { migrationsFolder: "./drizzle" });

    expect(await counts()).toEqual(c0);
    expect(await rows(sql`select ${VIEW_COLS} from ads_daily_v order by source, date, platform, level, coalesce(ad_id, ''), campaign_id`)).toEqual(v0);
    expect(await rows(sql`select sum(spend_cents)::int s from ads_daily_v where in_totals`)).toEqual(sum0);
    const newCols = await rows<{ n: number }>(sql`select count(*)::int n from ads_stats_daily where conversions is not null or conversions_value_cents is not null or search_is is not null or search_budget_lost_is is not null or search_rank_lost_is is not null or top_imp_pct is not null or abs_top_imp_pct is not null`);
    expect(newCols[0].n).toBe(0);
    for (const t of ["ads_keyword_daily", "ads_negatives", "ads_search_terms_daily", "google_recommendations", "kw_keywords", "kw_metrics_monthly", "kw_negative_items", "kw_negative_lists", "kw_positions_daily", "landing_pages"])
      expect((await rows<{ n: number }>(sql`select count(*)::int n from ${sql.identifier(t)}`))[0].n, t).toBe(0);
    // a second run is a no-op
    await migrate(dbm.db(), { migrationsFolder: "./drizzle" });
    expect(await counts()).toEqual(c0);
  });
  it("after 0019 Google counts in the totals by campaign rows only (detail levels stay out), an old API row of Meta is unchanged", async () => {
    await dbm.db().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency) values
      ('google', '1234567890', 'campaign', 'g1', 'g1', 'polar', '2026-11-02', 'api', 800, 'EUR'), ('google', '1234567890', 'ad_group', 'gg', 'g1', 'polar', '2026-11-02', 'api', 800, 'EUR'),
      ('google', '1234567890', 'keyword', 'gg~1', 'g1', 'polar', '2026-11-02', 'api', 300, 'EUR')`);
    const g = await rows<{ level: string; in_totals: boolean }>(sql`select level, in_totals from ads_daily_v where platform = 'google' order by level`);
    expect(g).toEqual([{ level: "ad_group", in_totals: false }, { level: "campaign", in_totals: true }, { level: "keyword", in_totals: false }]);
    const [m] = await rows<{ in_totals: boolean }>(sql`select in_totals from ads_daily_v where source = 'api' and platform = 'meta' and level = 'ad' and campaign_id = 'c1'`);
    expect(m.in_totals).toBe(true);
  });
  it("the file has a rollback plan and its only DROP is the view ads_daily_v", () => {
    const f = readFileSync("drizzle/0019_m2_google.sql", "utf8");
    const code = f.split("\n").filter((l) => !l.startsWith("--")).join("\n");
    expect(code.match(/\bDROP\b[^;]*/gi)).toEqual(['DROP VIEW "public"."ads_daily_v"']);
    expect(code).not.toMatch(/\bDELETE\b|\bTRUNCATE\b|ALTER COLUMN|DROP COLUMN|RENAME/i);
    expect(f).toMatch(/ROLLBACK PLAN/);
  });
});
