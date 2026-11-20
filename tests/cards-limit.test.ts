/** M1-5: the limit of 3–5 cards, the queue, urgent cards outside the limit, suppression, snooze, dismiss with a reason, expiry; pure ranking and the database run. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { selectCards, clampLimit, priorityScore, isSuppressed, dedupeKey, DEFAULT_LIMIT, MIN_LIMIT, MAX_LIMIT } from "@/lib/marketing/cards/engine";
import type { Candidate } from "@/lib/marketing/cards/types";
import { seedUsers, apiRow, mkDeal, setTargets, dayAgo } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

const cand = (id: string, o: Partial<Candidate> & { mid?: number } = {}): Candidate => ({
  ruleKey: "G2", objectPlatform: "meta", objectId: id, objectName: id, title: `t ${id}`, observation: "o",
  evidence: { window: { from: "a", to: "b" }, facts: [], sufficiency: "enough" }, proposal: { action: "a", kind: "pause", topic: "money" },
  moneyEffect: o.mid ? { lowCents: o.mid, highCents: o.mid } : null, confidence: "high", urgency: "normal", ...o,
} as Candidate);

describe("limit (pure)", () => {
  it("default 3, bounds 3..5, garbage falls back", () => {
    expect([DEFAULT_LIMIT, MIN_LIMIT, MAX_LIMIT]).toEqual([3, 3, 5]);
    expect([clampLimit(1), clampLimit(3), clampLimit(4), clampLimit(5), clampLimit(9), clampLimit("x"), clampLimit(undefined), clampLimit(4.9)]).toEqual([3, 3, 4, 5, 5, 3, 3, 4]);
  });
  it("seven cards: the best three are active, the rest is the queue, in order of the money", () => {
    const r = selectCards(Array.from({ length: 7 }, (_, i) => cand(`c${i}`, { mid: (i + 1) * 1000 })));
    expect(r.filter((x) => x.shown === "active").map((x) => x.candidate.objectId)).toEqual(["c6", "c5", "c4"]);
    expect(r.filter((x) => x.shown === "queued")).toHaveLength(4);
    expect(r.map((x) => x.score)).toEqual([...r.map((x) => x.score)].sort((a, b) => b - a));
  });
  it("limit 5 gives five active; exactly the limit leaves no queue", () => {
    expect(selectCards(Array.from({ length: 7 }, (_, i) => cand(`c${i}`, { mid: 100 + i })), 5).filter((x) => x.shown === "active")).toHaveLength(5);
    expect(selectCards(Array.from({ length: 3 }, (_, i) => cand(`c${i}`, { mid: 100 + i })), 3).every((x) => x.shown === "active")).toBe(true);
    expect(selectCards([], 3)).toEqual([]);
  });
  it("urgent cards are outside the limit and first", () => {
    const r = selectCards([...Array.from({ length: 4 }, (_, i) => cand(`n${i}`, { mid: 10_000 })), cand("u1", { urgency: "urgent", mid: 1 }), cand("u2", { urgency: "urgent", mid: 1 })]);
    expect(r.slice(0, 2).map((x) => x.candidate.objectId).sort()).toEqual(["u1", "u2"]);
    expect(r.filter((x) => x.shown === "active")).toHaveLength(2 + 3);
    expect(r.filter((x) => x.shown === "queued")).toHaveLength(1);
  });
  it("confidence and urgency weigh the score; no effect uses a tenth of the spend base", () => {
    expect(priorityScore(cand("a", { mid: 10_000, confidence: "low" }))).toBe(50);
    expect(priorityScore(cand("a", { mid: 10_000, confidence: "medium" }))).toBe(80);
    expect(priorityScore(cand("a", { mid: 10_000, confidence: "high", urgency: "urgent" }))).toBe(300);
    expect(priorityScore({ ...cand("a"), moneyEffect: null, rankBaseCents: 50_000 })).toBe(50);
  });
  it("equal scores keep a stable order by name", () => {
    expect(selectCards([cand("b", { mid: 5 }), cand("a", { mid: 5 })]).map((x) => x.candidate.objectId)).toEqual(["a", "b"]);
  });
});

describe("suppression (pure)", () => {
  const now = new Date("2026-11-18T08:00:00Z"); const c = cand("c1");
  it("«не показывать»: for the object, for the whole rule, until a date", () => {
    expect(isSuppressed(c, "polar", [{ ruleKey: "G2", objectId: "c1", until: null }], [], now)).toBe(true);
    expect(isSuppressed(c, "polar", [{ ruleKey: "G2", objectId: "c2", until: null }], [], now)).toBe(false);
    expect(isSuppressed(c, "polar", [{ ruleKey: "G2", objectId: "", until: null }], [], now)).toBe(true);
    expect(isSuppressed(c, "polar", [{ ruleKey: "G3", objectId: "c1", until: null }], [], now)).toBe(false);
    expect(isSuppressed(c, "polar", [{ ruleKey: "G2", objectId: "c1", until: new Date(now.getTime() + 1) }], [], now)).toBe(true);
    expect(isSuppressed(c, "polar", [{ ruleKey: "G2", objectId: "c1", until: new Date(now.getTime()) }], [], now)).toBe(false);
  });
  it("72 hours of quiet after a decision on the same object: 71 h 59 m quiet, 72 h not", () => {
    const key = dedupeKey("polar", c);
    const at = (h: number) => new Date(now.getTime() - h * 3_600_000);
    expect(isSuppressed(c, "polar", [], [{ dedupeKey: key, status: "applied", decidedAt: at(71.99) }], now)).toBe(true);
    expect(isSuppressed(c, "polar", [], [{ dedupeKey: key, status: "applied", decidedAt: at(72) }], now)).toBe(false);
    expect(isSuppressed(c, "homestory", [], [{ dedupeKey: key, status: "dismissed", decidedAt: at(1) }], now)).toBe(false);
  });
});

describe("the engine on the database", () => {
  const TODAY = "2026-11-18";
  const NOW = new Date(`${TODAY}T08:00:00+02:00`);
  let dbm: typeof import("@/lib/db"); let store: typeof import("@/lib/marketing/cards/store");
  let u: Awaited<ReturnType<typeof seedUsers>>;
  beforeAll(async () => { dbm = await import("@/lib/db"); store = await import("@/lib/marketing/cards/store"); });
  afterAll(async () => { await dbm.closeDb(); });
  beforeEach(async () => { await resetDb(); u = await seedUsers(); await setTargets(u.owner, "polar", { cplCents: 1_000, monthlyBudgetCents: 900_000 }); });
  /** n campaigns that spend 30 € in 14 days and bring no leads, tracking confirmed → G2 fires for each. */
  async function campaigns(n: number) {
    for (let i = 0; i < n; i++) {
      for (let d = 14; d >= 1; d--) await apiRow(dayAgo(TODAY, d), "polar", `c${i}`, { name: `Камп ${i}`, spend: 2.15 + i * 0.1, clicks: 12 });
      await store.confirmTracking(u.owner, "polar", "meta", `c${i}`, true);
    }
    for (let i = 0; i < 8; i++) await mkDeal("polar", { source: "meta_lead", campaign: "Другая", at: dayAgo(TODAY, 20 + i) });
  }
  const run = (at = NOW) => store.runCardsEngine("polar", at, { today: TODAY });
  const all = () => dbm.db().select().from(dbm.schema.marketingCards);

  it("seven firing campaigns: never more than the limit (+ urgent) active, the rest queued, nothing lost", async () => {
    await campaigns(7);
    const r = await run();
    const rows = await all();
    const g2 = rows.filter((c) => c.ruleKey === "G2");
    expect(g2).toHaveLength(7);
    const active = rows.filter((c) => c.status === "active"), urgent = active.filter((c) => c.urgency === "urgent");
    expect(active.length - urgent.length).toBeLessThanOrEqual(3);
    expect(rows.filter((c) => c.status === "queued").length).toBe(rows.length - active.length);
    expect(r.active).toBe(active.length); expect(r.queued).toBe(rows.length - active.length);
    expect((await store.listCards(u.owner, ["polar"])).length).toBe(active.length);
  });
  it("the owner raises the limit to 5; 9 is clamped to 5 and the next run shows more", async () => {
    await campaigns(7);
    await run();
    const before = (await all()).filter((c) => c.status === "active").length;
    await store.setRule(u.owner, "polar", "_engine", { params: { limit: 9 } });
    expect((await store.loadRuleParams("polar")).limit).toBe(5);
    await run();
    const after = (await all()).filter((c) => c.status === "active").length;
    expect(after).toBeGreaterThan(before);
  });
  it("a re-run the same day updates the cards, no second row per object", async () => {
    await campaigns(4);
    const a = await run(); const b = await run(new Date(NOW.getTime() + 3_600_000));
    expect(a.created).toBeGreaterThan(0); expect(b.created).toBe(0); expect(b.updated).toBe(a.created);
    expect(new Set((await all()).map((c) => c.dedupeKey)).size).toBe((await all()).length);
  });
  it("правило владельца «эту не трогай» останавливает карточку до показа; живая карточка уходит в «истекла»", async () => {
    await campaigns(2);
    await run();
    const before = (await all()).filter((c) => c.ruleKey === "G2");
    expect(before.map((c) => c.objectExternalId).sort()).toEqual(["c0", "c1"]);
    const { createLesson } = await import("@/lib/ai/loop/lessons");
    await createLesson({ business: "polar", area: "ads", rule: "Кампанию c0 не трогай", kind: "rule", fns: ["ads"], constraint: { type: "never_touch", objectId: "c0" }, ownerDirect: true });
    await run(new Date(NOW.getTime() + 3_600_000));
    const rows = (await all()).filter((c) => c.ruleKey === "G2");
    expect(rows.find((c) => c.objectExternalId === "c0")!.status).toBe("expired");
    expect(rows.find((c) => c.objectExternalId === "c1")!.status).not.toBe("expired");
    expect((await store.listCards(u.owner, ["polar"])).some((c) => c.objectExternalId === "c0")).toBe(false);
    // «ИИ учтёт» для рекламы теперь правда: правило проверяется кодом в движке карточек
    expect((await import("@/lib/ai/loop")).aiWillLearn("ads.pause")).toBe(true);
  });
  it("no data → no cards (and no crash)", async () => {
    const r = await run();
    expect(r).toMatchObject({ created: 0, active: 0, queued: 0 }); expect(await all()).toEqual([]);
  });
  it("a card that stops firing expires; a snoozed one keeps its pause", async () => {
    await campaigns(1);
    await run();
    const [g2] = (await all()).filter((c) => c.ruleKey === "G2");
    await store.snoozeCard(u.owner, g2.id, 3, NOW);
    await run(new Date(NOW.getTime() + 86_400_000)); // still firing but snoozed: untouched
    expect((await dbm.db().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, g2.id)))[0].status).toBe("snoozed");
    expect((await store.listCards(u.owner, ["polar"])).filter((c) => c.ruleKey === "G2")).toEqual([]);
    await run(new Date(NOW.getTime() + 4 * 86_400_000)); // the pause is over: back as active
    expect((await dbm.db().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, g2.id)))[0].status).toBe("active");
    // a lead arrives → the rule no longer fires → expired
    await mkDeal("polar", { source: "meta_lead", campaign: "Камп 0", at: dayAgo(TODAY, 2) });
    await run(new Date(NOW.getTime() + 4 * 86_400_000));
    expect((await dbm.db().select().from(dbm.schema.marketingCards).where(eq(dbm.schema.marketingCards.id, g2.id)))[0].status).toBe("expired");
  });
  it("dismiss needs a reason; the object stays quiet for 72 hours, «не показывать» keeps the rule quiet for good", async () => {
    await campaigns(2);
    await run();
    const [c0, c1] = (await all()).filter((c) => c.ruleKey === "G2").sort((a, b) => a.objectExternalId.localeCompare(b.objectExternalId));
    await expect(store.dismissCard(u.owner, c0.id, { reason: "ну" })).rejects.toMatchObject({ httpStatus: 422 });
    await store.dismissCard(u.owner, c0.id, { reason: "Кампания тестовая" }, NOW);
    await store.dismissCard(u.owner, c1.id, { reason: "Знаем, так задумано", suppress: true }, NOW);
    await run(new Date(NOW.getTime() + 3_600_000));
    expect((await all()).filter((c) => c.ruleKey === "G2" && ["active", "queued"].includes(c.status))).toHaveLength(0);
    await run(new Date(NOW.getTime() + 73 * 3_600_000));
    const live = (await all()).filter((c) => c.ruleKey === "G2" && ["active", "queued"].includes(c.status));
    expect(live.map((c) => c.objectExternalId)).toEqual([c0.objectExternalId]); // c1 is suppressed for good
    await expect(store.dismissCard(u.owner, live[0].id, { reason: "ещё раз закрыть" })).resolves.toBeUndefined();
    await expect(store.dismissCard(u.owner, live[0].id, { reason: "и ещё раз" })).rejects.toMatchObject({ httpStatus: 409 });
  });
  it("only the owner and the manager of the business decide; another business and SMM cannot", async () => {
    await campaigns(1); await run();
    const [c] = (await all()).filter((x) => x.ruleKey === "G2");
    await expect(store.snoozeCard(u.mgrHs, c.id)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(store.snoozeCard(u.smm, c.id)).rejects.toMatchObject({ status: 403 });
    await expect(store.snoozeCard(u.mgrPolar, c.id)).resolves.toBeUndefined();
  });
});
