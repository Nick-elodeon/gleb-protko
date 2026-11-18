/**
 * M3-8: ad name parsing, link priority, creative rules (T1: a conclusion only with ≥ 3 creatives × ≥ 1 000 impressions and no
 * confounding; CT1/CT2/C4), the weekly brief (numbers ⊂ facts, shot ids ⊂ catalogue), SMM sees creative analytics without money.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let NP: typeof import("@/lib/marketing/creative/name-parse"), AN: typeof import("@/lib/marketing/creative/analytics"), CR: typeof import("@/lib/marketing/rules/creative"), L: typeof import("@/lib/marketing/creative/links"), BR: typeof import("@/lib/marketing/creative/brief"), dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client");
beforeAll(async () => {
  NP = await import("@/lib/marketing/creative/name-parse"); AN = await import("@/lib/marketing/creative/analytics"); CR = await import("@/lib/marketing/rules/creative");
  L = await import("@/lib/marketing/creative/links"); BR = await import("@/lib/marketing/creative/brief"); dbm = await import("@/lib/db"); client = await import("@/lib/ai/client");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });
afterEach(() => client.setFixtureClient(null));

const cr = (o: Partial<import("@/lib/marketing/creative/analytics").CreativeInput> & { angle?: string; hook?: string; character?: string }): import("@/lib/marketing/creative/analytics").CreativeInput => ({
  adId: o.adId ?? Math.random().toString(36).slice(2), adName: o.adName ?? "ad", campaignId: "c1", active: o.active ?? true, firstDay: null, ageDays: o.ageDays ?? 10,
  linked: o.linked ?? true, tags: o.tags === null ? null : { angle: o.angle ?? "P-RIT", hookType: o.hook ?? "scene", character: o.character ?? "owner", langText: "ru", format: "reel15" },
  impressions: o.impressions ?? 2000, clicks: o.clicks ?? 20, spendCents: o.spendCents ?? 1000, leads: o.leads ?? 0, video3s: 0, thruplay: 0, frequency: o.frequency ?? 1.5, ctrPeak: o.ctrPeak ?? null, ctrLast7: o.ctrLast7 ?? null,
});
const input = (creatives: ReturnType<typeof cr>[], cpl: number | null = 2000) => ({ business: "polar", today: "2026-11-18", targets: { cplCents: cpl, monthlyBudgetCents: 70000, budgetAssumed: true, dailyCapCents: null }, campaigns: [], ads: [], month: { spentMtdCents: 0, dayOfMonth: 18, daysInMonth: 30, daysElapsed: 17 }, health: { level: "green" }, lastDataDay: "2026-11-17", creatives }) as never;

describe("ad name convention", () => {
  it("PRC_P-CHOICE_R20_HOBJ_TRN_RU_v1_2611 → tags; anything else → null", () => {
    expect(NP.parseAdName("PRC_P-CHOICE_R20_HOBJ_TRN_RU_v1_2611")).toEqual({ business: "polar", angle: "P-CHOICE", format: "reel30", lengthBucket: "16-30", hookType: "objection_answer", character: "trainer", lang: "ru", version: "v1", yymm: "2611" });
    expect(NP.parseAdName("HS_H-MEASURE_C_HQ_MST_LV_v2_2611")).toMatchObject({ business: "homestory", format: "carousel", hookType: "question", character: "master", lang: "lv" });
    for (const bad of ["static", "PRC_H-FIT_R20_HOBJ_TRN_RU_v1_2611", "PRC_P-CHOICE_R20_HXXX_TRN_RU_v1_2611", "PRC_P-CHOICE_R20_HOBJ_TRN_DE_v1_2611"]) expect(NP.parseAdName(bad), bad).toBeNull();
  });
});

describe("T1: tag conclusions", () => {
  it("< 3 creatives × 1 000 impressions → «мало данных», no card", () => {
    const cs = [cr({ angle: "P-RIT", hook: "scene" }), cr({ angle: "P-RIT", hook: "question" }), cr({ angle: "P-FIRST", hook: "scene", impressions: 900 })];
    const r = CR.T1.evaluate(input(cs), CR.T1.defaults);
    expect(r.cards).toHaveLength(0);
    expect(r.watches.some((w) => w.objectId === "angle:P-FIRST" && /мало данных/.test(w.text))).toBe(true);
  });
  it("confounding: every «trainer» creative is also one angle → «мало данных», even with a big difference", () => {
    const cs = [
      ...[1, 2, 3].map(() => cr({ character: "trainer", angle: "P-FIRST", hook: "scene", clicks: 80 })),
      ...[1, 2, 3].map((i) => cr({ character: "owner", angle: i === 1 ? "P-RIT" : "P-PLACE", hook: i === 1 ? "scene" : "question", clicks: 10 })),
    ];
    const r = CR.T1.evaluate(input(cs), CR.T1.defaults);
    expect(r.cards.find((c) => c.objectId === "character:trainer")).toBeUndefined();
    expect(r.watches.find((w) => w.objectId === "character:trainer")!.text).toMatch(/мало данных: все креативы/);
  });
  it("enough and not confounded → a card with the ratio to the account median", () => {
    const cs = [
      cr({ hook: "question", angle: "P-RIT", clicks: 60 }), cr({ hook: "question", angle: "P-FIRST", clicks: 60 }), cr({ hook: "question", angle: "P-PLACE", clicks: 60 }),
      cr({ hook: "scene", angle: "P-RIT", clicks: 20 }), cr({ hook: "scene", angle: "P-FIRST", clicks: 20 }), cr({ hook: "scene", angle: "P-PLACE", clicks: 20 }), cr({ hook: "scene", angle: "P-GIFT", clicks: 20 }),
    ];
    const r = CR.T1.evaluate(input(cs), CR.T1.defaults);
    const c = r.cards.find((x) => x.objectId === "hookType:question")!;
    expect(c.title).toMatch(/лучше медианы/);
    expect(c.proposal.topic).toBe("creative");
  });
});

describe("CT1 / CT2 / C4", () => {
  it("CT1: a weak hook after 6–15 € and 1 500 impressions → switch off; a normal one → stage 2", () => {
    const base = [1, 2, 3, 4].map(() => cr({ clicks: 30, impressions: 2000, ageDays: 40, spendCents: 5000 }));
    const weak = cr({ adId: "w", adName: "weak", clicks: 5, impressions: 2000, spendCents: 1000 });
    const ok = cr({ adId: "o", adName: "ok", clicks: 30, impressions: 2000, spendCents: 1000 });
    const r = CR.CT1.evaluate(input([...base, weak, ok]), CR.CT1.defaults);
    expect(r.cards.find((c) => c.objectId === "w")!.proposal.kind).toBe("pause");
    expect(r.cards.find((c) => c.objectId === "o")!.proposal.kind).toBe("info");
  });
  it("CT2: no leads after 2.5 × CPL with 100+ clicks → check tracking and switch off; fewer clicks → watch", () => {
    const r = CR.CT2.evaluate(input([cr({ adId: "a", spendCents: 6000, clicks: 120, leads: 0 }), cr({ adId: "b", spendCents: 6000, clicks: 50 })]), CR.CT2.defaults);
    expect(r.cards.map((c) => c.objectId)).toEqual(["a"]);
    expect(r.watches.map((w) => w.objectId)).toEqual(["b"]);
  });
  it("C4: active ads without tags → one card", () => {
    const r = CR.C4.evaluate(input([cr({ linked: false, tags: null }), cr({ linked: false, tags: null }), cr({})]), CR.C4.defaults);
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0].title).toBe("Разметить креативы: 2");
  });
});

describe("links: priority studio > manual > name > hash", () => {
  it("a lower source never overwrites a higher one; an unconfirmed hash match changes nothing", async () => {
    expect(await L.upsertLink({ platform: "meta", adExternalId: "a1", business: "polar", source: "name_parse" })).toBe(true);
    expect(await L.upsertLink({ platform: "meta", adExternalId: "a1", business: "polar", source: "hash_match", materialIds: ["m"] })).toBe(false);
    expect(await L.upsertLink({ platform: "meta", adExternalId: "a1", business: "polar", source: "manual", confirmedBy: "00000000-0000-4000-8000-0000000000a1" })).toBe(true);
    expect(await L.upsertLink({ platform: "meta", adExternalId: "a1", business: "polar", source: "name_parse" })).toBe(false);
    expect(await L.upsertLink({ platform: "meta", adExternalId: "a1", business: "polar", source: "studio" })).toBe(true);
    const [row] = await dbm.db().select().from(dbm.schema.adCreativeLinks);
    expect(row.linkSource).toBe("studio");
  });
  it("name sync writes tags with set_by=name and never over a person's tags", async () => {
    await dbm.db().insert(dbm.schema.adsObjects).values([
      { platform: "meta", accountId: "act", level: "ad", externalId: "a1", business: "polar", name: "PRC_P-CHOICE_R20_HOBJ_TRN_RU_v1_2611", status: "ACTIVE" },
      { platform: "meta", accountId: "act", level: "ad", externalId: "a2", business: "polar", name: "PRC_P-RIT_R15_HSC_OWN_LV_v1_2611", status: "ACTIVE" },
    ]);
    await L.tagByHand("polar", "meta", "a2", { angle: "P-PLACE" }, "00000000-0000-4000-8000-0000000000a1");
    expect(await L.syncNameLinks("polar")).toBe(1);
    const tags = await dbm.db().select().from(dbm.schema.creativeTags);
    expect(tags.find((t) => t.setBy === "name")).toMatchObject({ angle: "P-CHOICE", hookType: "objection_answer" });
    expect(tags.find((t) => t.setBy === "human")).toMatchObject({ angle: "P-PLACE" });
  });
});

describe("creative_brief", () => {
  const facts = { business: "polar" as const, slices: [{ dim: "hookType", value: "question", creatives: 3, ctrPct: 150 }], fatigue: [{ ad: "x", ageDays: 21, frequency: 3.4, ctrDropPct: 38 }], gaps: [{ angle: "P-CHOICE", shots: ["P-07"] }] };
  it("numbers ⊂ facts and shot ids ⊂ catalogue", () => {
    const good = { hypotheses: [{ title: "Хук-вопрос дал 150 % медианы: проверить на P-07", variable: "hook_type" as const, change: "scene → question", budgetCents: 1500, criterion: "кликабельность не ниже медианы" }], shoot: [{ shotId: "P-07", count: 2 }] };
    expect(BR.validateBrief(good, facts)).toEqual([]);
    expect(BR.validateBrief({ ...good, hypotheses: [{ ...good.hypotheses[0], title: "Хук-вопрос даст +40 % заявок" }] }, facts).join()).toMatch(/Число 40/);
    expect(BR.validateBrief({ ...good, shoot: [{ shotId: "P-99", count: 1 }] }, facts).join()).toMatch(/P-99/);
  });
  it("template brief: gaps → shooting request with catalogue ids, strong slices → one hypothesis", () => {
    const b = BR.templateBrief(facts);
    expect(b.shoot).toEqual([{ shotId: "P-07", count: 2 }]);
    expect(b.hypotheses).toHaveLength(1);
    expect(b.hypotheses[0].budgetCents).toBeLessThanOrEqual(BR.BRIEF_MAX_BUDGET_CENTS);
    expect(BR.validateBrief(b, facts)).toEqual([]);
  });
  it("a model answer with an invented number falls back to the template; hypotheses become Lab ideas", async () => {
    client.setFixtureClient(fixture(() => ({ hypotheses: [{ title: "Вырастет на 77 %", variable: "hook_type", change: "x → y", budgetCents: 1000, criterion: "рост на 77 %" }], shoot: [] })).client);
    const r = await BR.weeklyBrief("polar", "2026-11-18");
    expect(r.mode).toBe("template");
    const p = await BR.publishBrief("polar", "2026-11-18", BR.templateBrief({ ...r.facts, slices: facts.slices, gaps: facts.gaps }));
    expect(p.ideas).toBe(1);
    expect(p.shootLine).toBe("2 × P-07 (Владелец отвечает на одно возражение)");
    const ideas = await dbm.db().select().from(dbm.schema.labItems).where(eq(dbm.schema.labItems.kind, "idea"));
    expect(ideas).toHaveLength(1);
  });
});

describe("SMM sees creative analytics without money (P2-12)", () => {
  it("maskMoney drops euros for a role without ads.read", () => {
    const rows = [{ value: "P-RIT", spendCents: 1234, creatives: 3 }];
    expect(AN.maskMoney(rows, false)).toEqual([{ value: "P-RIT", creatives: 3 }]);
    expect(AN.maskMoney(rows, true)).toEqual(rows);
  });
});
