/** Заказы из выигранных сделок Bitrix: закрытый заказ + платёж на сумму сделки, лиды и открытые сделки не трогаются, повтор без дублей. */
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db");
let mod: typeof import("@/lib/import/bitrix/orders");
const db = () => dbm.db();
const S = () => dbm.schema;

beforeAll(async () => { dbm = await import("@/lib/db"); mod = await import("@/lib/import/bitrix/orders"); });
beforeEach(async () => { await resetDb(); });

async function seed() {
  const [c] = await db().insert(S().contacts).values({ name: "Anna", business: "homestory" } as never).returning();
  const [pc] = await db().insert(S().pipelines).values({ business: "homestory", key: "bx9", name: "Химчистка штор", source: "bitrix" }).returning();
  const [ps] = await db().insert(S().pipelines).values({ business: "homestory", key: "bx15", name: "Повторные продажи", source: "bitrix" }).returning();
  const closed = new Date("2025-05-10T10:00:00Z");
  const base = { business: "homestory" as const, contactId: c.id, externalSystem: "bitrix", createdAt: new Date("2025-04-01T10:00:00Z") };
  const [d1] = await db().insert(S().deals).values({ ...base, title: "Clean", stage: "pk:WON", status: "won", value: "250.50", pipelineId: pc.id, closedAt: closed, externalId: "deal:1" }).returning();
  const [d2] = await db().insert(S().deals).values({ ...base, title: "Sew", stage: "pk:WON", status: "won", value: "0", pipelineId: ps.id, closedAt: closed, externalId: "deal:2" }).returning();
  await db().insert(S().deals).values({ ...base, title: "Lead", stage: "leads:WON", status: "won", value: "99", externalId: "lead:3" });
  await db().insert(S().deals).values({ ...base, title: "Open", stage: "pk:NEW", status: "open", value: "99", externalId: "deal:4" });
  await db().insert(S().dealProductRows).values({ dealId: d1.id, name: "Химчистка", quantity: "2", unit: "м", priceCents: 12525 });
  return { c, d1, d2, closed };
}

describe("заказы из сделок Bitrix", () => {
  it("создаёт закрытые заказы и платежи, повтор ничего не дублирует", async () => {
    const { d1, d2, closed } = await seed();
    const dry = await mod.createOrdersFromBitrixDeals({ dryRun: true });
    expect(dry).toMatchObject({ won: 2, created: 2, payments: 1, zeroAmount: 1, revenueCents: 25050, byKind: { cleaning: 1, sewing: 1 } });
    expect(await db().select().from(S().orders)).toHaveLength(0);

    const rep = await mod.createOrdersFromBitrixDeals();
    expect(rep).toMatchObject({ created: 2, payments: 1 });
    const orders = await db().select().from(S().orders);
    const o1 = orders.find((o) => o.dealId === d1.id)!;
    expect(o1).toMatchObject({ kind: "cleaning", stage: "done", total: "250.50", paid: "250.50" });
    expect(o1.completedAt?.toISOString()).toBe(closed.toISOString());
    expect(o1.note).toContain("Химчистка × 2 м — 125.25 €");
    expect(orders.find((o) => o.dealId === d2.id)).toMatchObject({ kind: "sewing", total: "0.00" });
    const pays = await db().select().from(S().payments);
    expect(pays).toHaveLength(1);
    expect(pays[0]).toMatchObject({ amount: "250.50", source: "bitrix", clientKey: "bitrix:deal:1", orderId: o1.id });
    expect(pays[0].paidAt.toISOString()).toBe(closed.toISOString());
    const acts = await db().execute(sql`select count(*)::int as n from activities`) as unknown as { n: number }[];
    expect(acts[0].n).toBe(0);

    const again = await mod.createOrdersFromBitrixDeals();
    expect(again).toMatchObject({ created: 0, alreadyHadOrder: 2 });
    expect(await db().select().from(S().payments)).toHaveLength(1);
  });
});
