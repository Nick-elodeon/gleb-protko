/** M1-4: SMM sees no money on the Overview: the money blocks are not even loaded (not just hidden); materials and posts on approval remain. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, apiRow, mkDeal, mkPayment, dayAgo } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

const TODAY = "2026-11-18";
let dbm: typeof import("@/lib/db"); let sum: typeof import("@/lib/marketing/summary"); let scope: typeof import("@/lib/marketing/scope"); let per: typeof import("@/lib/marketing/period");
let flags: typeof import("@/lib/auth/flags"); let view: typeof import("@/components/marketing/overview-view"); let cards: typeof import("@/lib/marketing/cards/store");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); sum = await import("@/lib/marketing/summary"); scope = await import("@/lib/marketing/scope"); per = await import("@/lib/marketing/period"); flags = await import("@/lib/auth/flags"); view = await import("@/components/marketing/overview-view"); cards = await import("@/lib/marketing/cards/store"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); flags.clearFeatureFlagCache(); u = await seedUsers();
  for (let n = 14; n >= 1; n--) await apiRow(dayAgo(TODAY, n), "polar", "c1", { spend: 12.34, clicks: 20 });
  const d = await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: dayAgo(TODAY, 4) });
  await mkPayment("polar", d.contactId, 321, dayAgo(TODAY, 3));
});
const load = (who: typeof u.smm) => sum.loadOverview(who, scope.resolveMarketingScope(who, "polar", undefined), per.parseParams({}), TODAY);
const html = (data: Awaited<ReturnType<typeof load>>) => renderToStaticMarkup(createElement(view.OverviewView, { data }));

describe("SMM", () => {
  it("the data carries no money at all: no blocks, no total, no banners, no cards, no protection or competitors lines", async () => {
    const o = await load(u.smm);
    expect(o.money).toBe(false);
    expect(o.blocks).toEqual([]); expect(o.total).toBeNull(); expect(o.unassigned).toBeNull(); expect(o.banners).toEqual([]);
    expect(o.decisions).toBeNull(); expect(o.protection).toBeNull();
    expect(JSON.stringify(o)).not.toMatch(/1234|12,34|12\.34|32100|321/);
  });
  it("the page has no € amounts, no «Расход», no cost per lead; it says money is hidden and links to the content", async () => {
    const h = html(await load(u.smm));
    expect(h).not.toMatch(/€/); expect(h).not.toMatch(/Расход|Цена заявки|Выручка/);
    expect(h).toContain("Деньги скрыты для вашей должности"); expect(h).toContain('href="/content"');
  });
  it("posts on approval and new materials are shown", async () => {
    const posts = await dbm.db().insert(dbm.schema.posts).values([{ business: "polar", format: "post", status: "ready", caption: "a" }, { business: "polar", format: "post", status: "pending_approval", caption: "b" }, { business: "homestory", format: "post", status: "ready", caption: "c" }, { business: "polar", format: "post", status: "ready", caption: "no card" }] as never).returning();
    // round 2: one definition (awaiting-approval.ts) — a «ready» post waits for approval only while its approval card is open
    await dbm.db().insert(dbm.schema.approvals).values(posts.filter((p) => p.caption !== "no card").map((p) => ({ kind: "post.publish", entityType: "post", entityId: p.id, title: p.caption, business: p.business, status: "pending" })) as never);
    await dbm.db().insert(dbm.schema.materialItems).values([{ business: "polar", kind: "photo", state: "inbox", peopleState: "unknown" }, { business: "polar", kind: "photo", state: "ready", peopleState: "none" }, { business: "homestory", kind: "photo", state: "inbox", peopleState: "unknown" }] as never);
    const o = await load(u.smm);
    expect(o.pendingContent).toBe(2); // only Polar: the SMM works for one business
    expect(o.materials).toEqual({ fresh: 2, needDecision: 1 });
    const h = html(o);
    expect(h).toContain("Посты на согласовании"); expect(h).toContain("Новые материалы"); expect(h).toContain("1 ждут решения по людям на кадре");
  });
  it("cards: the SMM sees only creative ones, without euro facts and effect; money cards are invisible", async () => {
    await flags.setFeatureFlag("marketing.assistant", true);
    const base = { business: "polar" as const, objectExternalId: "c1", observation: "x", shownOn: TODAY, expiresAt: new Date(Date.now() + 86_400_000) };
    await dbm.db().insert(dbm.schema.marketingCards).values([
      { ...base, ruleKey: "G4", title: "Деньги", dedupeKey: "m", evidence: { facts: [{ key: "s", label: "Потрачено", value: 4200, unit: "cents", money: true }], window: { from: "a", to: "b" }, sufficiency: "enough" } as never, proposal: { action: "x", kind: "pause", topic: "money" } as never, moneyEffectLowCents: 100, moneyEffectHighCents: 200 },
      { ...base, ruleKey: "M4", title: "Креатив устал", dedupeKey: "c", evidence: { facts: [{ key: "f", label: "Частота", value: 3.4, unit: "ratio" }, { key: "s", label: "Потрачено", value: 4200, unit: "cents", money: true }], window: { from: "a", to: "b" }, sufficiency: "enough" } as never, proposal: { action: "Заменить креатив", kind: "creative", topic: "creative" } as never, moneyEffectLowCents: 100, moneyEffectHighCents: 200 },
    ] as never);
    const list = await cards.listCards(u.smm, ["polar"]);
    expect(list.map((c) => c.title)).toEqual(["Креатив устал"]);
    expect(list[0].effect).toBeNull(); expect(list[0].evidence.facts.map((f) => f.key)).toEqual(["f"]);
    expect(JSON.stringify(list)).not.toContain("4200");
    expect((await cards.listCards(u.owner, ["polar"])).map((c) => c.title).sort()).toEqual(["Деньги", "Креатив устал"]);
  });
});

describe("the owner sees the same business with money", () => {
  it("blocks, total absent for one business, numbers in the page", async () => {
    const o = await load(u.owner);
    expect(o.money).toBe(true); expect(o.blocks).toHaveLength(1);
    const h = html(o);
    expect(h).toMatch(/172,76/); // 14 × 12,34 €
    expect(h).toContain("Путь до денег");
  });
});
