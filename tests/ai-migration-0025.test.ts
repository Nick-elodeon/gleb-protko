/**
 * Миграция 0025 ai_loop: применяется на чистой базе (весь путь 0000…0025) и на базе с данными (0000…0024 + строки ads_lessons,
 * design_lessons, ai_config 20 €, задачи) — данные целы, ads_lessons перенесены, бюджет 60 €; повторный прогон 0025 ничего не ломает.
 * В конце схема полная, следующий файл тестов стартует как обычно.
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

async function wipe() {
  await dbm.db().execute(sql`drop schema if exists drizzle cascade`);
  await dbm.db().execute(sql`drop schema public cascade`);
  await dbm.db().execute(sql`create schema public`);
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  dir = mkdtempSync(join(tmpdir(), "mig0024-"));
  mkdirSync(join(dir, "meta"));
  const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { idx: number; tag: string }[] };
  expect(journal.entries.some((e) => e.tag === "0025_ai_loop")).toBe(true); // later migrations (0027 …) may follow
  const before = journal.entries.filter((e) => e.idx <= 24);
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify({ ...journal, entries: before }));
  for (const e of before) cpSync(`drizzle/${e.tag}.sql`, join(dir, `${e.tag}.sql`));
});
afterAll(async () => { rmSync(dir, { recursive: true, force: true }); await resetDb(); await dbm.closeDb(); });

describe("0025 ai_loop", () => {
  it("applies on a clean database", async () => {
    await wipe();
    await migrate(dbm.db(), { migrationsFolder: "./drizzle" });
    const t = await rows<{ n: number }>(sql`select count(*)::int as n from information_schema.tables where table_name in ('ai_proposals', 'ai_agent_stats')`);
    expect(t[0].n).toBe(2);
    expect(await rows(sql`select * from ai_agent_stats`)).toEqual([]);
    const cols = await rows<{ c: string }>(sql`select column_name as c from information_schema.columns where table_name = 'design_lessons'`);
    for (const c of ["agent_keys", "skill_key", "polarity", "constraint", "source_proposal_id", "hits", "last_applied_at", "supersedes", "owner_direct", "expires_at"]) expect(cols.map((x) => x.c)).toContain(c);
    for (const [tbl, col] of [["tasks", "send_after"], ["month_closes", "profit_snapshot"], ["material_collections", "proposal_id"], ["ads_actions", "proposal_id"], ["ai_runs", "skill_versions"]]) {
      expect((await rows(sql`select 1 from information_schema.columns where table_name = ${tbl} and column_name = ${col}`)).length, `${tbl}.${col}`).toBe(1);
    }
  });

  it("applies on a database with data: rows kept, ads_lessons moved into design_lessons, AI budget 60 €, re-run is harmless", async () => {
    await wipe();
    await migrate(dbm.db(), { migrationsFolder: dir });
    await dbm.db().execute(sql`insert into ads_lessons (id, business, rule, evidence, status) values
      ('11111111-1111-4111-8111-111111111111', 'homestory', 'Пауза в выходные снижает цену заявки', '{"n":3}', 'active'),
      ('22222222-2222-4222-8222-222222222222', null, 'Кандидат', '{}', 'candidate')`);
    await dbm.db().execute(sql`insert into design_lessons (business, scope, area, rule, status) values ('polar', 'brand', 'design', 'Крупный заголовок', 'active')`);
    await dbm.db().execute(sql`insert into ai_config (id, monthly_cents) values (1, 2000)`);
    await dbm.db().execute(sql`insert into tasks (title) values ('Старая задача')`);
    await migrate(dbm.db(), { migrationsFolder: "./drizzle" });

    const dl = await rows<{ id: string; area: string; rule: string; status: string; agent_keys: string[]; owner_direct: boolean; hits: number }>(sql`select id, area, rule, status, agent_keys, owner_direct, hits from design_lessons order by rule`);
    expect(dl).toHaveLength(3);
    const moved = dl.find((x) => x.id === "11111111-1111-4111-8111-111111111111")!;
    expect(moved).toMatchObject({ area: "ads", status: "active", agent_keys: ["marketing_insights"], owner_direct: false, hits: 0 });
    expect(dl.find((x) => x.rule === "Крупный заголовок")).toMatchObject({ area: "design", agent_keys: [] });
    expect((await rows(sql`select 1 from ads_lessons`)).length).toBe(2);
    expect((await rows<{ m: number }>(sql`select monthly_cents as m from ai_config`))[0].m).toBe(6000);
    expect((await rows<{ s: unknown }>(sql`select send_after as s from tasks`))[0].s).toBeNull();

    // повторный прогон тела 0025: IF NOT EXISTS / ON CONFLICT — без ошибок и без дублей
    const body = readFileSync("drizzle/0025_ai_loop.sql", "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const st of body) await dbm.db().execute(sql.raw(st));
    expect((await rows(sql`select 1 from design_lessons`)).length).toBe(3);
  });
});
