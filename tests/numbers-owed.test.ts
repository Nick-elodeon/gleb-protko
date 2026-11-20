/**
 * «Нам должны» (П4, W2): ONE function `owed()`; an order and the invoice of the same order are one debt, a payment is read from ONE journal, and every
 * screen (Today line, /finance, the report, the metric `money.debt`, `receivables()`) prints the same number with the same caption.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let N: typeof import("@/lib/numbers");
let PAY: typeof import("@/lib/crm/payments");
let overview: typeof import("@/lib/overview");
let metrics: typeof import("@/lib/metrics/resolve");
const D = () => dbm.db();
const TODAY = "2026-11-20";
const NOW = new Date("2026-11-20T10:00:00+02:00");
type Biz = "polar" | "homestory";
let seq = 0;

beforeAll(async () => { dbm = await import("@/lib/db"); N = await import("@/lib/numbers"); PAY = await import("@/lib/crm/payments"); overview = await import("@/lib/overview"); metrics = await import("@/lib/metrics/resolve"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

async function client(name: string) {
  const [c] = await D().insert(dbm.schema.contacts).values({ name, businesses: ["polar", "homestory"], phone: `+3712700${1000 + ++seq}` }).returning();
  return c;
}
async function order(contactId: string, total: number, o: { stage?: string; paid?: number } = {}) {
  const [x] = await D().insert(dbm.schema.orders).values({ number: 100 + ++seq, kind: "sewing", contactId, total: String(total), paid: String(o.paid ?? 0), stage: (o.stage ?? "in_work") as never }).returning();
  return x;
}
async function invoice(business: Biz, contactId: string, totalCents: number, o: { orderId?: string; status?: string; due?: string } = {}) {
  const [x] = await D().insert(dbm.schema.invoices).values({
    business, contactId, orderId: o.orderId ?? null, kind: "invoice", status: (o.status ?? "issued") as never, number: `T-${++seq}`, issueDate: "2026-11-01", dueDate: o.due ?? "2026-12-01",
    vat: { mode: "included", rate: 21 }, netCents: Math.round(totalCents / 1.21), vatCents: totalCents - Math.round(totalCents / 1.21), totalCents,
  } as never).returning();
  return x;
}
const owed = (biz: Biz[] = ["polar", "homestory"]) => N.owed(biz, TODAY, NOW);

describe("owed(): each euro once", () => {
  it("an order without an invoice is a debt; a cancelled or fully paid order is not", async () => {
    const c = await client("Анна");
    await order(c.id, 925);
    await order(c.id, 100, { paid: 100 });
    await order(c.id, 500, { stage: "cancelled" });
    const o = await owed();
    expect(o.value).toBe(92_500);
    expect(o.items).toHaveLength(1);
    expect(o.orders).toBe(1);
  });

  it("the invoice of an order is NOT added on top of the order: 1 000 € order + 1 000 € invoice = 1 000 € owed, however the invoice is paid", async () => {
    const c = await client("Борис");
    const ord = await order(c.id, 1000);
    const inv = await invoice("homestory", c.id, 100_000, { orderId: ord.id });
    expect((await owed()).value).toBe(100_000);
    // 400 € paid ON THE INVOICE (the payment carries the order too): one journal, one remainder
    await PAY.recordPayment({ contactId: c.id, business: "homestory", orderId: ord.id, invoiceId: inv.id, amountCents: 40_000, method: "transfer", clientKey: "owed-1" });
    const o = await owed();
    expect(o.value).toBe(60_000);
    expect(o.items).toHaveLength(1);
    expect(o.items[0]).toMatchObject({ kind: "order", debtCents: 60_000, totalCents: 100_000, paidCents: 40_000 });
  });

  it("an invoice WITHOUT an order is a debt of its own, read from the payment journal (not the cached paid sum); credit notes reduce it", async () => {
    const c = await client("Вера");
    const inv = await invoice("polar", c.id, 32_670);
    expect((await owed()).value).toBe(32_670);
    expect((await owed(["homestory"])).value).toBe(0);
    await PAY.recordPayment({ contactId: c.id, business: "polar", invoiceId: inv.id, amountCents: 10_000, method: "card", clientKey: "owed-2" });
    expect((await owed()).value).toBe(22_670);
    await D().insert(dbm.schema.invoices).values({ business: "polar", contactId: c.id, kind: "credit", status: "issued", number: "T-C", reversesId: inv.id, issueDate: "2026-11-05",
      vat: { mode: "included", rate: 21 }, netCents: -1_000, vatCents: 0, totalCents: -1_000 } as never);
    expect((await owed()).value).toBe(21_670);
  });

  it("draft, void and paid invoices are not debts", async () => {
    const c = await client("Глеб");
    await invoice("polar", c.id, 10_000, { status: "draft" });
    await invoice("polar", c.id, 20_000, { status: "void" });
    await invoice("polar", c.id, 30_000, { status: "paid" });
    expect((await owed()).value).toBe(0);
  });

  it("the audit demo: 6 orders = 2 180 €, some of them with invoices, plus 4 invoices without an order: ONE number, every part named", async () => {
    const a = await client("A"), b = await client("B"), c = await client("C");
    const orders = [925, 140, 520, 120, 95, 380];
    const made = [] as { id: string }[];
    for (const [i, v] of orders.entries()) made.push(await order([a, b, c][i % 3].id, v, { stage: i < 2 ? "ready" : "in_work" }));
    await invoice("homestory", a.id, 92_500, { orderId: made[0].id }); // the invoice of a listed order: not added
    await invoice("homestory", b.id, 14_000, { orderId: made[1].id });
    for (const v of [43_560, 32_670, 21_780, 10_890]) await invoice("polar", c.id, v); // 1 089 € of invoices without an order
    const o = await owed();
    expect(o.value).toBe(218_000 + 108_900);
    expect(o.orders).toBe(6);
    expect(o.invoices).toBe(4);
    expect(o.clients).toBe(3);
    expect(o.phrase).toBe("3 клиента должны");
    expect(o.parts.map((p) => [p.scope, p.value])).toEqual([["homestory", 218_000], ["polar", 108_900]]);
    expect(o.parts.reduce((s, p) => s + (p.value ?? 0), 0)).toBe(o.value);
    expect(o.source).toMatch(/^заказы и счета: HomeStory .*2.180.*€, Polar .*1.089.*€$/);
  });

  it("late = a ready order or an invoice past its due date, each counted once", async () => {
    const c = await client("Д");
    await order(c.id, 300, { stage: "ready" });
    await order(c.id, 200, { stage: "in_work" });
    await invoice("polar", c.id, 15_000, { due: "2026-11-10" }); // overdue
    await invoice("polar", c.id, 5_000, { due: "2026-12-10" }); // not yet
    const o = await owed();
    expect(o.value).toBe(30_000 + 20_000 + 15_000 + 5_000);
    expect(o.readyCents).toBe(30_000);
    expect(o.overdueCents).toBe(15_000);
    expect(o.lateCents).toBe(45_000);
  });
});

describe("one number on every screen", () => {
  it("owed() = receivables() = the metric money.debt = the owner line = owedV1 (old name)", async () => {
    const u = await seedUsers();
    const c = await client("Е");
    await order(c.id, 925);
    const inv = await invoice("polar", c.id, 32_670);
    void inv;
    const o = await owed();
    expect(o.value).toBe(92_500 + 32_670);
    expect((await overview.receivables()).cents).toBe(o.value);
    expect((await metrics.resolveDay("money.debt", TODAY)).value).toBe((o.value ?? 0) / 100);
    expect((await N.ownerLine(u.owner, TODAY)).owed?.value).toBe(o.value);
    expect((await N.owedV1(["polar", "homestory"], TODAY)).value).toBe(o.value);
    expect((await overview.attention(["polar", "homestory"])).debtCents).toBe(o.value);
    // the caption of every screen is the same words: period «на 20.11» and the source with parts
    expect(o.period.label).toBe("на 20.11");
    expect((await N.ownerLine(u.owner, TODAY)).owed?.source).toBe(o.source);
  });
});
