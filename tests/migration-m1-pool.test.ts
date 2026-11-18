import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

describe("migration 0017_m1_meta_pool (pool part)", () => {
  const sql = readFileSync("drizzle/0017_m1_meta_pool.sql", "utf8");
  it("pool side only adds: no RENAME or ALTER COLUMN, the only DROP is the rebuilt ads_daily_v (Meta side)", () => {
    expect(sql).not.toMatch(/\bRENAME\b|ALTER COLUMN/i);
    expect([...sql.matchAll(/^DROP\s+(\w+)\s+"public"\."(\w+)"/gm)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["VIEW ads_daily_v"]);
    expect(sql).toMatch(/CREATE TABLE "material_usages"/);
    expect(sql).toMatch(/CREATE TABLE "material_consents"/);
  });
  it("is the only new migration of the package", () => {
    const j = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { tag: string }[] };
    expect(j.entries.filter((e) => e.tag.startsWith("0017_"))).toHaveLength(1);
    expect(j.entries.filter((e) => e.tag.includes("m1_meta_pool"))).toHaveLength(1);
  });
});
