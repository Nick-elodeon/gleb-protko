/** M3-12 (critic P1-16 сценарий 2): a negative keyword that cuts an active keyword or a hot / brand cluster is blocked. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let N: typeof import("@/lib/ads/negatives"), dbm: typeof import("@/lib/db");
beforeAll(async () => { N = await import("@/lib/ads/negatives"); dbm = await import("@/lib/db"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

describe("negative keyword conflicts", () => {
  it("«пошив штор» while «пошив штор рига» is active → block; stems and diacritics are ignored", () => {
    expect(N.conflictsWith("пошив штор", ["пошив штор рига", "карнизы"])).toEqual(["пошив штор рига"]);
    expect(N.conflictsWith("шторы", ["пошив штор рига"])).toEqual(["пошив штор рига"]);
    expect(N.conflictsWith("aizkari", ["aizkaru šūšana rīgā"])).toEqual(["aizkaru šūšana rīgā"]);
    expect(N.conflictsWith("Rīga", ["aizkari riga"])).toEqual(["aizkari riga"]);
  });
  it("unrelated negatives pass", () => {
    expect(N.conflictsWith("вакансия", ["пошив штор рига"])).toEqual([]);
    expect(N.conflictsWith("бесплатно скачать", ["пошив штор рига", "шторы недорого"])).toEqual([]);
  });
  it("active cabinet keywords of the business are protected; another business and paused keywords are not", async () => {
    await dbm.db().insert(dbm.schema.adsObjects).values([
      { platform: "google", accountId: "1", level: "keyword", externalId: "k1", business: "homestory", keywordText: "пошив штор рига", status: "ENABLED", name: "k1" },
      { platform: "google", accountId: "1", level: "keyword", externalId: "k2", business: "homestory", keywordText: "химчистка штор", status: "PAUSED", name: "k2" },
      { platform: "google", accountId: "1", level: "keyword", externalId: "k3", business: "polar", keywordText: "сауна рига", status: "ENABLED", name: "k3" },
    ]);
    expect(await N.negativeConflicts("homestory", "пошив штор")).toEqual(["пошив штор рига"]);
    expect(await N.negativeConflicts("homestory", "химчистка")).toEqual([]);
    expect(await N.negativeConflicts("homestory", "сауна")).toEqual([]);
  });
});
