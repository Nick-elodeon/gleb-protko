/**
 * M1-5 (+P1-7): minimal `tracking.health` and the flag «трекинг подтверждён» are wired to the card engine. A campaign that leads to a
 * site on Tilda (leads without a touch) never gets «Выключить»; Lead Ads (deterministic) and confirmed campaigns do.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { guardDecision, guardConfidence, isGuarded, UNCONFIRMED_TEXT } from "@/lib/marketing/rules/guards";
import { healthLevel, utmTemplateOk, HEALTH_MIN_LEADS } from "@/lib/tracking/health";
import { dayAgo, seedUsers, apiRow, mkDeal, setTargets } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

describe("guards (pure)", () => {
  it("G2, G3 and CT2 are guarded, G9 is not", () => {
    expect(["G2", "G3", "CT2"].every(isGuarded)).toBe(true);
    expect(isGuarded("G9")).toBe(false);
    expect(guardDecision("G9", "unconfirmed", "red")).toEqual({ allowed: true });
  });
  it("confirmed and deterministic pass; unconfirmed passes only on a green business", () => {
    expect(guardDecision("G2", "confirmed", "red").allowed).toBe(true);
    expect(guardDecision("G2", "deterministic", "red").allowed).toBe(true);
    expect(guardDecision("G2", "unconfirmed", "green").allowed).toBe(true);
    for (const lvl of ["yellow", "red", "unknown"] as const) expect(guardDecision("G2", "unconfirmed", lvl)).toEqual({ allowed: false, watch: UNCONFIRMED_TEXT });
  });
  it("confidence follows the strength of the proof", () => {
    expect(guardConfidence("confirmed", "red")).toBe("high");
    expect(guardConfidence("deterministic", "red")).toBe("medium");
    expect(guardConfidence("unconfirmed", "green")).toBe("medium");
    expect(guardConfidence("unconfirmed", "red")).toBe("low");
  });
  it("health level: unknown below the volume, then 70 % / 40 % boundaries", () => {
    expect(healthLevel(HEALTH_MIN_LEADS - 1, HEALTH_MIN_LEADS - 1)).toBe("unknown");
    expect(healthLevel(10, 7)).toBe("green");
    expect(healthLevel(10, 6)).toBe("yellow");
    expect(healthLevel(10, 4)).toBe("yellow");
    expect(healthLevel(10, 3)).toBe("red");
  });
  it("G13 on a UTM template: null while the template is unknown", () => {
    expect(utmTemplateOk(null)).toBeNull();
    expect(utmTemplateOk("?utm_source=meta&utm_medium=paid&utm_campaign={{campaign.name}}")).toBe(true);
    expect(utmTemplateOk("?ref=ads")).toBe(false);
  });
});

describe("guards on the engine (database)", () => {
  const TODAY = "2026-11-18";
  let dbm: typeof import("@/lib/db"); let store: typeof import("@/lib/marketing/cards/store"); let health: typeof import("@/lib/tracking/health");
  let owner: import("@/lib/auth").Session;
  beforeAll(async () => { dbm = await import("@/lib/db"); store = await import("@/lib/marketing/cards/store"); health = await import("@/lib/tracking/health"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => {
    await resetDb();
    ({ owner } = await seedUsers());
    await setTargets(owner, "polar", { cplCents: 1_000, monthlyBudgetCents: 90_000 });
  });
  const sessionFor = async (email: string) => {
    const auth = await import("@/lib/auth");
    const [u] = await dbm.db().insert(dbm.schema.users).values({ email, name: email, passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"] } as never).returning();
    return auth.sessionFromUser(u);
  };
  const guarded = async () => (await store.listCards(owner, ["polar"])).filter((c) => ["G2", "G3"].includes(c.ruleKey));
  const spendDays = async (id: string, name: string) => { for (let n = 14; n >= 1; n--) await apiRow(dayAgo(TODAY, n), "polar", id, { name, spend: 2.15, impressions: 700, clicks: 11 }); };

  it("Tilda: the campaign spends 30 €, leads arrive without a source → health red, no card «Выключить», only «Наблюдаем: трекинг не подтверждён»", async () => {
    await spendDays("c-tilda", "Tilda | LV");
    for (let i = 0; i < 8; i++) await mkDeal("polar", { source: "web", campaign: null, at: dayAgo(TODAY, 3 + i) }); // 8 leads, none with a source
    expect((await health.trackingHealth("polar", dayAgo(TODAY, 28), dayAgo(TODAY, 1))).level).toBe("red");
    const run = await store.runCardsEngine("polar", new Date(`${TODAY}T08:00:00+02:00`), { today: TODAY });
    expect(run.watches.find((w) => w.objectId === "c-tilda")?.text).toMatch(/трекинг не подтверждён/);
    expect(await guarded()).toEqual([]);
  });

  it("Lead Ads: deterministic attribution of THIS campaign lets the rule speak despite a red business", async () => {
    await spendDays("c-lead", "Lead Ads | LV");
    for (let i = 0; i < 8; i++) await mkDeal("polar", { source: "web", at: dayAgo(TODAY, 3 + i) });
    await mkDeal("polar", { source: "meta_lead", campaign: "Other campaign", at: dayAgo(TODAY, 20) }); // another campaign's form: no effect here
    await store.runCardsEngine("polar", new Date(`${TODAY}T08:00:00+02:00`), { today: TODAY });
    expect(await guarded()).toEqual([]);
    await mkDeal("polar", { source: "meta_lead", campaign: "Lead Ads | LV", at: dayAgo(TODAY, 20) }); // outside the 14-day window, so «0 заявок» still holds
    await store.runCardsEngine("polar", new Date(`${TODAY}T08:05:00+02:00`), { today: TODAY });
    expect((await guarded()).map((c) => c.ruleKey)).toEqual(["G2"]);
  });

  it("owner confirms tracking on the campaign → the rule speaks; un-confirming silences it again", async () => {
    await spendDays("c-site", "Site | LV");
    for (let i = 0; i < 8; i++) await mkDeal("polar", { source: "web", at: dayAgo(TODAY, 3 + i) });
    const at = new Date(`${TODAY}T08:00:00+02:00`);
    await store.runCardsEngine("polar", at, { today: TODAY });
    expect(await guarded()).toEqual([]);
    await store.confirmTracking(owner, "polar", "meta", "c-site", true, "форма проверена");
    await store.runCardsEngine("polar", at, { today: TODAY });
    const [card] = await guarded();
    expect(card).toMatchObject({ ruleKey: "G2", objectExternalId: "c-site", confidence: "high" });
    await store.confirmTracking(owner, "polar", "meta", "c-site", false);
    await store.runCardsEngine("polar", at, { today: TODAY });
    expect(await guarded()).toEqual([]);
  });

  it("only the owner confirms tracking", async () => {
    const mgrPolar = await sessionFor("polar-manager@t.l");
    await expect(store.confirmTracking(mgrPolar, "polar", "meta", "c-x", true)).rejects.toMatchObject({ status: 403 });
  });
});
