/** M6-6: «три числа» — levels of the unattributed share; > 40 % → the assistant does not name the return; > 30 % → no reallocation. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, apiRow } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"); let T: typeof import("@/lib/tracking/three-numbers"); let chat: typeof import("@/lib/marketing/chat"); let funnel: typeof import("@/lib/tracking/funnel");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); T = await import("@/lib/tracking/three-numbers"); chat = await import("@/lib/marketing/chat"); funnel = await import("@/lib/tracking/funnel"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seedUsers(); });

const TODAY = new Date().toISOString().slice(0, 10);
const day = (n: number) => new Date(Date.now() - n * 86_400_000);
async function leads(business: "polar" | "homestory", attributed: number, unknown: number) {
  for (let i = 0; i < attributed + unknown; i++) {
    const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name: `c${i}`, businesses: [business] } as never).returning();
    await dbm.db().insert(dbm.schema.leadAttribution).values({ business, contactId: c.id, leadKind: "form", sourceRef: `t:${business}:${i}`, leadAt: day(3 + (i % 10)),
      ...(i < attributed ? { platform: "meta", method: "click_id", confidence: "high", campaignId: "1" } : { platform: "unknown", method: "unknown", confidence: "none" }) });
  }
}

describe("pure", () => {
  it("levels: ≤ 20 % green, ≤ 40 % yellow, > 40 % red, < 5 leads unknown", () => {
    expect(T.shareLevel(2, 10)).toBe("green"); expect(T.shareLevel(4, 10)).toBe("yellow"); expect(T.shareLevel(5, 10)).toBe("red"); expect(T.shareLevel(1, 4)).toBe("unknown");
    expect(T.threeNumbers(12, 8, 3, 10)).toMatchObject({ platform: 12, crm: 8, unattributed: 3, share: 0.3, level: "yellow" });
  });
  it("aiMayNameReturn: immature cohort or > 40 % unattributed → no; reallocation only ≤ 30 %", () => {
    expect(T.aiMayNameReturn({ unattributedShare: 0.41, cohortMature: true }).ok).toBe(false);
    expect(T.aiMayNameReturn({ unattributedShare: 0.1, cohortMature: false }).ok).toBe(false);
    expect(T.aiMayNameReturn({ unattributedShare: 0.4, cohortMature: true }).ok).toBe(true);
    expect(T.reallocationAllowed(0.31)).toBe(false); expect(T.reallocationAllowed(0.3)).toBe(true); expect(T.reallocationAllowed(null)).toBe(false);
  });
});

describe("funnel and the chat snapshot", () => {
  it("> 40 % unattributed: the funnel is red, the chat snapshot withholds the price of a payment", async () => {
    await leads("polar", 5, 5);
    await apiRow(new Date(Date.now() - 4 * 86_400_000).toISOString().slice(0, 10), "polar", "1", { spend: 100, leads: 9 });
    const f = await funnel.loadFunnel("polar", new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10), TODAY);
    expect(f.three.meta).toMatchObject({ platform: 9, crm: 5, unattributed: 5, level: "red" });
    expect(f.steps[0]).toMatchObject({ count: 10, attributed: 5, unattributed: 5, priceCents: 2000 });
    expect(f.unattributed).toHaveLength(5);
    const snap = await chat.moneySnapshot(u.owner, "polar", 30);
    expect(snap.facts.map((x) => x.id)).not.toContain("price_paid");
    expect(snap.withheld.join(" ")).toMatch(/40 %/);
    expect(snap.withheld.join(" ")).toMatch(/30 %/);
  });
  it("≤ 40 %: the price of a payment may be named (when there are payments)", async () => {
    await leads("polar", 9, 1);
    await apiRow(new Date(Date.now() - 4 * 86_400_000).toISOString().slice(0, 10), "polar", "1", { spend: 90 });
    const [la] = await dbm.db().select().from(dbm.schema.leadAttribution).limit(1);
    await dbm.db().insert(dbm.schema.payments).values({ business: "polar", contactId: la.contactId, amount: "40", kind: "payment", paidAt: new Date() } as never);
    const snap = await chat.moneySnapshot(u.owner, "polar", 30);
    expect(snap.facts.find((x) => x.id === "price_paid")).toMatchObject({ value: 9000, unit: "cents" });
  });
});
