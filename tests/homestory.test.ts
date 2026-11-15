import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { SignJWT } from "jose";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => (cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

import * as pricing from "@/lib/pricing";
import * as money from "@/lib/money";

let dbm: typeof import("@/lib/db");
let quote: typeof import("@/lib/quote");
let pay: typeof import("@/lib/crm/payments");
let events: typeof import("@/lib/crm/events");
let orders: typeof import("@/lib/orders");
let userId = "";

const D = () => dbm.db();
const S = () => dbm.schema;
const json = (body: unknown, method = "POST") => new Request("http://x/api", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const tctx = (token: string) => ({ params: Promise.resolve({ token }) });

async function contact(over: Partial<typeof dbm.schema.contacts.$inferInsert> = {}) {
  const [c] = await D().insert(S().contacts).values({ name: "Анна Берзиня", phone: "+37129990000", email: "anna.secret@example.com", address: "Секретная улица 7-13", businesses: ["homestory"], ...over }).returning();
  return c;
}
async function mkOrder(contactId: string, over: Partial<typeof dbm.schema.orders.$inferInsert> = {}) {
  const [o] = await D().insert(S().orders).values({ number: 5000 + Math.floor(Math.random() * 90000), kind: "sewing", contactId, address: "Секретная улица 7-13", note: "ВНУТРЕННЯЯ ЗАМЕТКА мастерской", ...over }).returning();
  return o;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  quote = await import("@/lib/quote");
  pay = await import("@/lib/crm/payments");
  events = await import("@/lib/crm/events");
  orders = await import("@/lib/orders");
  const [u] = await D().insert(S().users).values({ email: "owner@test.local", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  userId = u.id;
  cookieValue = await new SignJWT({ userId: u.id, role: "owner", name: "Глеб" }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars"));
});
afterAll(async () => { await dbm.closeDb(); });

describe("pricing", () => {
  const calc = { foldFactor: 2, reservePercent: 10, roundStep: 0.5 };
  it("fabric meters round up to the step", () => {
    expect(pricing.fabricMeters(200, calc)).toBe(4.5); // 2 * 2 * 1.1 = 4.4
    expect(pricing.fabricMeters(250, calc)).toBe(5.5); // 5.5 exactly stays 5.5
    expect(pricing.fabricMeters(100, { ...calc, reservePercent: 0 })).toBe(2);
    expect(pricing.fabricMeters(0, calc)).toBe(0);
    expect(pricing.fabricMeters(NaN, calc)).toBe(0);
  });
  it("parses comma decimals", () => {
    expect(pricing.parseNumber("12,5")).toBe(12.5);
    expect(pricing.parseNumber("1 240,50")).toBe(1240.5);
    expect(pricing.parseNumber("abc")).toBeNull();
    expect(pricing.parsePriceEuro("18,50")).toBe(18.5);
  });
  it("prefills quote lines from measurement items", () => {
    const l = pricing.linesFromItems([{ room: "Гостиная", windows: 2, kind: "Портьеры", fabric: "Лён", widthCm: 240, heightCm: 260, price: 300 }]);
    expect(l).toEqual([{ title: "Гостиная: Портьеры, Лён, окон: 2, 240×260 см", qty: 1, unit: "шт", price: 300 }]);
  });
});

describe("quote totals: 20 reference cases", () => {
  const cases: [string, { qty: number; price: number }[], number, number, "included" | "excluded" | "off", number, number][] = [
    // name, lines(cents), discount%, prepay%, vat mode, expected total, expected prepay
    ["simple", [{ qty: 1, price: 10000 }], 0, 50, "off", 10000, 5000],
    ["qty fraction", [{ qty: 4.5, price: 1850 }], 0, 50, "off", 8325, 4163],
    ["discount 10", [{ qty: 1, price: 123456 }], 10, 50, "off", 111110, 55555],
    ["vat included", [{ qty: 2, price: 5000 }], 0, 30, "included", 10000, 3000],
    ["vat excluded", [{ qty: 1, price: 10000 }], 0, 50, "excluded", 12100, 6050],
    ["excluded + discount", [{ qty: 1, price: 10000 }], 10, 0, "excluded", 10890, 0],
    ["0.1+0.2", [{ qty: 1, price: 10 }, { qty: 1, price: 20 }], 0, 0, "off", 30, 0],
    ["birthday 18%", [{ qty: 3, price: 33333 }], 18, 50, "included", 81999, 41000],
    ["many lines", Array.from({ length: 10 }, () => ({ qty: 1.25, price: 999 })), 0, 50, "off", 12490, 6245],
    ["rounding half up", [{ qty: 1, price: 1 }], 50, 0, "off", 0, 0],
    ["discount 100", [{ qty: 1, price: 5000 }], 100, 50, "off", 0, 0],
    ["empty", [], 10, 50, "included", 0, 0],
    ["big", [{ qty: 100, price: 1_000_000 }], 12.5, 50, "included", 87_500_000, 43_750_000],
    ["tiny qty", [{ qty: 0.001, price: 100000 }], 0, 0, "off", 100, 0],
    ["33.33 discount", [{ qty: 1, price: 10000 }], 33.33, 0, "off", 6667, 0],
    ["prepay 100", [{ qty: 1, price: 777 }], 0, 100, "off", 777, 777],
    ["excluded 21", [{ qty: 7, price: 1429 }], 0, 50, "excluded", 12104, 6052],
    ["included 21 same total", [{ qty: 7, price: 1429 }], 0, 50, "included", 10003, 5002],
    ["two disc lines", [{ qty: 1, price: 999 }, { qty: 1, price: 1001 }], 15, 50, "off", 1700, 850],
    ["comma input path", [{ qty: money.parseMoney("2,5")! / 100, price: money.parseMoney("18,40")! }], 0, 0, "off", 4600, 0],
  ];
  for (const [name, lines, disc, prepay, mode, total, pre] of cases) {
    it(name, () => {
      const t = money.quoteTotals({ lines, discountPercent: disc, prepayPercent: prepay, vat: { mode, rate: 21 } });
      expect(t.total).toBe(total);
      expect(t.prepay).toBe(pre);
      expect(t.prepay + t.balance).toBe(t.total);
    });
  }
});

describe("quote lifecycle", () => {
  it("creates a draft from the measurement, numbers it <order>-<version>, and reuses an open draft", async () => {
    const c = await contact();
    const o = await mkOrder(c.id, { items: [{ room: "Гостиная", windows: 1, kind: "Портьеры", price: 400 }] });
    const q = await quote.createQuote(o.id, { id: userId, name: "Глеб" });
    expect(q.number).toBe(`${o.number}-1`);
    expect(q.status).toBe("draft");
    expect(q.lines).toHaveLength(1);
    expect(q.lines[0].price).toBe(400);
    expect(q.token.length).toBeGreaterThanOrEqual(22); // 128 bits base64url
    expect(Number(q.prepayPercent)).toBe(50);
    expect((await quote.createQuote(o.id)).id).toBe(q.id);
  });

  it("freezes after send, emits quote_sent once, newVersion declines the old one, accept sets orders.total", async () => {
    const c = await contact();
    const o = await mkOrder(c.id);
    const q = await quote.createQuote(o.id);
    await expect(quote.sendQuote(q.id)).rejects.toThrow(/хотя бы одну позицию/);
    const seen: unknown[] = [];
    const off = events.on("quote_sent", (p) => { seen.push(p); });
    await quote.updateDraft(q.id, { lines: [{ title: "Пошив", qty: 4.5, unit: "м", price: 18.5 }, { title: "Монтаж", qty: 1, unit: "услуга", price: 60 }], discountPercent: 10, discountLabel: "Повторный", prepayPercent: 50, terms: "t", language: "ru", validUntil: "2099-01-01" });
    const r = await quote.sendQuote(q.id, { name: "Глеб" });
    expect(r.already).toBe(false);
    expect((await quote.sendQuote(q.id)).already).toBe(true);
    off();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ quoteId: q.id, orderId: o.id, contactId: c.id });
    await expect(quote.updateDraft(q.id, { lines: [{ title: "Другая цена", qty: 1, unit: "шт", price: 1 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "", language: "ru", validUntil: null })).rejects.toThrow(/заморожено/);
    const v2 = await quote.newVersion(q.id);
    expect(v2.number).toBe(`${o.number}-2`);
    expect(v2.status).toBe("draft");
    expect(v2.token).not.toBe(q.token);
    expect((await quote.getQuote(q.id)).status).toBe("declined");
    await quote.updateDraft(v2.id, { lines: [{ title: "Пошив", qty: 1, unit: "шт", price: 200 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "", language: "ru", validUntil: "2099-01-01" });
    await quote.sendQuote(v2.id);
    const acc = await quote.acceptQuote(v2.id);
    expect(acc.totals.total).toBe(20000);
    const [o2] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(o2.total).toBe("200.00");
    await expect(quote.newVersion(v2.id)).rejects.toThrow(/принято/);
  });

  it("order total cannot be edited when an accepted quote exists", async () => {
    const c = await contact();
    const o = await mkOrder(c.id);
    const q = await quote.createQuote(o.id);
    await quote.updateDraft(q.id, { lines: [{ title: "X", qty: 1, unit: "шт", price: 100 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "", language: "ru", validUntil: null });
    await quote.acceptQuote(q.id);
    await expect(orders.updateOrderFields(o.id, { total: 5 })).rejects.toThrow(/принятого КП/);
  });

  it("after acceptance POST /api/quotes does not open a parallel draft, and a second quote cannot be accepted", async () => {
    const c = await contact();
    const o = await mkOrder(c.id);
    const q = await quote.createQuote(o.id);
    await quote.updateDraft(q.id, { lines: [{ title: "X", qty: 1, unit: "шт", price: 100 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "", language: "ru", validUntil: null });
    await quote.acceptQuote(q.id);
    expect((await quote.createQuote(o.id)).id).toBe(q.id);
    // a stray second quote (e.g. inserted before the fix) still cannot overwrite the accepted total
    const [x] = await D().insert(S().quotes).values({ orderId: o.id, number: `${o.number}-9`, version: 9, lines: [{ title: "Y", qty: 1, unit: "шт", price: 1 }], status: "sent", token: quote.newToken() }).returning();
    await expect(quote.acceptQuote(x.id)).rejects.toThrow(/уже принято/);
    const [after] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(after.total).toBe("100.00");
  });

  it("rejects bad lines (negative price, zero qty) with a readable message", async () => {
    expect(() => quote.normalizeLines([{ title: "A", qty: 1, unit: "шт", price: -1 }])).toThrow(/цена/);
    expect(() => quote.normalizeLines([{ title: "A", qty: 0, unit: "шт", price: 5 }])).toThrow(/количество/);
    expect(quote.normalizeLines([{ title: "", qty: 1, unit: "шт", price: 0 }])).toEqual([]);
  });
});

describe("public page /q/[token]", () => {
  it("shows only safe fields, with no-store/noindex headers; revoked, unknown and expired look identical (410)", async () => {
    const { GET } = await import("@/app/(public)/q-legacy/[token]/route");
    const c = await contact();
    const o = await mkOrder(c.id);
    const q = await quote.createQuote(o.id);
    await quote.updateDraft(q.id, { lines: [{ title: "Пошив штор", qty: 2, unit: "шт", price: 150 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "Условия <b>тест</b>", language: "ru", validUntil: "2099-12-31" });
    await quote.sendQuote(q.id);
    const res = await GET(new Request(`http://x/q/${q.token}`), tctx(q.token) as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toMatch(/no-store/);
    expect(res.headers.get("x-robots-tag")).toMatch(/noindex/);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).toContain("Пошив штор");
    expect(html).toContain("Анна"); // first name in the greeting
    expect(html).not.toContain("Берзиня");
    for (const secret of ["37129990000", "29990000", "anna.secret", "Секретная улица", "ВНУТРЕННЯЯ ЗАМЕТКА"]) expect(html).not.toContain(secret);
    expect(html).toContain("&lt;b&gt;тест&lt;/b&gt;"); // escaped
    expect(html).toContain('name="robots" content="noindex');

    await quote.revokeLink(q.id);
    const revoked = await GET(new Request(`http://x/q/${q.token}`), tctx(q.token) as never);
    const unknown = await GET(new Request("http://x/q/AAAAAAAAAAAAAAAAAAAAAA"), tctx("AAAAAAAAAAAAAAAAAAAAAA") as never);
    const garbage = await GET(new Request("http://x/q/x"), tctx("x") as never);
    expect(revoked.status).toBe(410);
    expect(unknown.status).toBe(410);
    expect(garbage.status).toBe(410);
    expect(await revoked.text()).toBe(await unknown.text());
    const re = await quote.reissueLink(q.id);
    expect(re.token).not.toBe(q.token);
    expect((await GET(new Request(`http://x/q/${re.token}`), tctx(re.token) as never)).status).toBe(200);

    // long expired: past validUntil + grace -> 410
    await D().update(S().quotes).set({ validUntil: "2020-01-01" }).where(eq(S().quotes.id, q.id));
    expect((await GET(new Request(`http://x/q/${re.token}`), tctx(re.token) as never)).status).toBe(410);
    // recently expired: still opens with an "expired" banner
    const recent = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
    await D().update(S().quotes).set({ validUntil: recent }).where(eq(S().quotes.id, q.id));
    const exp = await GET(new Request(`http://x/q/${re.token}`), tctx(re.token) as never);
    expect(exp.status).toBe(200);
    expect(await exp.text()).toContain("истёк");
  });
});

describe("public quote as a company document", () => {
  it("shows company header, next step and contact buttons from settings; localized units; no client contacts", async () => {
    const { GET } = await import("@/app/(public)/q-legacy/[token]/route");
    const { setSetting } = await import("@/lib/settings");
    await setSetting("homestory.company", { name: "SIA HomeStory", regNo: "40001", vatNo: "LV40001", address: "Brīvības iela 1, Rīga", phone: "+371 26111222", email: "info@homestory.lv", iban: "", bank: "", showBank: false });
    const c = await contact();
    const o = await mkOrder(c.id);
    const q = await quote.createQuote(o.id);
    await quote.updateDraft(q.id, { lines: [{ title: "Римские шторы", qty: 2, unit: "шт", price: 150 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "", language: "lv", validUntil: "2099-12-31" });
    await quote.sendQuote(q.id);
    const html = await (await GET(new Request(`http://x/q/${q.token}`), tctx(q.token) as never)).text();
    expect(html).toContain("SIA HomeStory");
    expect(html).toContain("Brīvības iela 1, Rīga");
    expect(html).toContain('href="tel:+37126111222"');
    expect(html).toContain("https://wa.me/37126111222");
    expect(html).toContain('href="mailto:info@homestory.lv"');
    expect(html).toContain("Kas notiek tālāk");
    expect(html).toContain("gab."); // единица по языку КП
    expect(html).toContain("Анна");
    for (const secret of ["Берзиня", "37129990000", "29990000", "anna.secret", "Секретная улица"]) expect(html).not.toContain(secret);
    // пустые реквизиты не превращаются в пустые строки
    await setSetting("homestory.company", { name: "", regNo: "", vatNo: "", address: "", phone: "", email: "", iban: "", bank: "", showBank: false });
    const bare = await (await GET(new Request(`http://x/q/${q.token}`), tctx(q.token) as never)).text();
    expect(bare).not.toContain("tel:");
    expect(bare).not.toContain('<div class="co">');
  });
});

describe("payments in an order (B2)", () => {
  it("orders.paid equals the sum of non-void payments after 100 random operations", async () => {
    const c = await contact();
    const o = await mkOrder(c.id, { total: "5000" });
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const live = new Map<string, number>();
    for (let i = 0; i < 100; i++) {
      if (live.size > 0 && rnd() < 0.3) {
        const id = [...live.keys()][Math.floor(rnd() * live.size)];
        await pay.voidPayment(id, { reason: "опечатка" });
        live.delete(id);
      } else {
        const cents = 1 + Math.floor(rnd() * 99999);
        const kind = rnd() < 0.15 ? "refund" : rnd() < 0.3 ? "prepay" : "payment";
        const r = await pay.recordPayment({ orderId: o.id, amountCents: cents, kind: kind as never, method: "cash", clientKey: `k${i}` });
        live.set(r.payment.id, kind === "refund" ? -cents : cents);
      }
      if (i % 20 === 19) {
        const [x] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
        expect(money.toCents(x.paid)).toBe([...live.values()].reduce((a, b) => a + b, 0));
      }
    }
    const [x] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(money.toCents(x.paid)).toBe([...live.values()].reduce((a, b) => a + b, 0));
  });

  it("double submit with one clientKey = one row; 0.10 + 0.20 = 0.30", async () => {
    const c = await contact();
    const o = await mkOrder(c.id, { total: "10" });
    await Promise.all([1, 2, 3].map(() => pay.recordPayment({ orderId: o.id, amountCents: 10, clientKey: "same-key-1" })));
    await pay.recordPayment({ orderId: o.id, amountCents: 20, clientKey: "other-key" });
    const rows = await D().select().from(S().payments).where(eq(S().payments.orderId, o.id));
    expect(rows).toHaveLength(2);
    const [x] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(x.paid).toBe("0.30");
  });

  it("API: record, validate, void with reason; PATCH cannot set paid", async () => {
    const { POST } = await import("@/app/api/payments/route");
    const { DELETE } = await import("@/app/api/payments/[id]/route");
    const { PATCH } = await import("@/app/api/orders/[id]/route");
    const c = await contact();
    const o = await mkOrder(c.id, { total: "300" });
    const bad = await POST(json({ orderId: o.id, amount: "abc", clientKey: "abcdefgh1" }));
    expect(bad.status).toBe(400);
    const ok = await POST(json({ orderId: o.id, amount: "120,50", method: "transfer", kind: "prepay", paidAt: "2026-11-10T10:00", note: "Swedbank", clientKey: "api-key-0001" }));
    expect(ok.status).toBe(201);
    const body = await ok.json();
    expect(body.order.paid).toBe("120.50");
    expect(new Date(body.payment.paidAt).toISOString()).toBe("2026-11-10T08:00:00.000Z"); // Riga, UTC+2
    const again = await POST(json({ orderId: o.id, amount: "120,50", kind: "prepay", clientKey: "api-key-0001" }));
    expect(again.status).toBe(200);
    expect((await again.json()).duplicate).toBe(true);
    const noReason = await DELETE(json({}, "DELETE"), ctx(body.payment.id));
    expect(noReason.status).toBe(400);
    const v = await DELETE(json({ reason: "опечатка в сумме" }, "DELETE"), ctx(body.payment.id));
    expect(v.status).toBe(200);
    const [x] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(x.paid).toBe("0.00");
    const acts = await D().select().from(S().activities).where(eq(S().activities.contactId, c.id));
    expect(acts.filter((a) => a.kind === "payment").length).toBeGreaterThanOrEqual(2);
    // paid is not accepted by PATCH (ignored by the schema)
    await PATCH(json({ paid: 999, note: "x" }, "PATCH"), ctx(o.id));
    const [y] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(y.paid).toBe("0.00");
  });

  it("future payment date and missing order give readable errors", async () => {
    const { POST } = await import("@/app/api/payments/route");
    const future = await POST(json({ orderId: "00000000-0000-4000-8000-000000000000", amount: 5, paidAt: "2099-01-01T10:00", clientKey: "future-key-1" }));
    expect(future.status).toBe(422);
    const none = await POST(json({ orderId: "00000000-0000-4000-8000-000000000000", amount: 5, clientKey: "missing-key-1" }));
    expect(none.status).toBe(404);
  });
});

describe("orders API (B1, QA)", () => {
  it("items editable after creation; Riga time independent of the device; assignee/fabric saved", async () => {
    const { PATCH } = await import("@/app/api/orders/[id]/route");
    const c = await contact();
    const o = await mkOrder(c.id);
    const r = await PATCH(json({ items: [{ room: "Спальня", windows: 2, kind: "Римские", price: 250.5 }], measureAt: "2026-07-15T14:00", assigneeId: userId, fabricStatus: "ordered", total: 250.5 }, "PATCH"), ctx(o.id));
    expect(r.status).toBe(200);
    const [x] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(x.items[0].room).toBe("Спальня");
    expect(x.measureAt!.toISOString()).toBe("2026-07-15T11:00:00.000Z"); // summer: UTC+3
    expect(x.assigneeId).toBe(userId);
    expect(x.fabricStatus).toBe("ordered");
    expect(x.total).toBe("250.50");
    const neg = await PATCH(json({ items: [{ room: "A", windows: 1, kind: "B", price: -5 }] }, "PATCH"), ctx(o.id));
    expect(neg.status).toBe(400);
    const badUser = await PATCH(json({ assigneeId: "00000000-0000-4000-8000-000000000000" }, "PATCH"), ctx(o.id));
    expect(badUser.status).toBe(422);
  });

  it("a dry-cleaning order cannot go to a sewing-only stage; cancelled is always allowed; bad ids are 404", async () => {
    const { PATCH, GET } = await import("@/app/api/orders/[id]/route");
    const c = await contact();
    const o = await mkOrder(c.id, { kind: "cleaning" });
    const bad = await PATCH(json({ stage: "measure" }, "PATCH"), ctx(o.id));
    expect(bad.status).toBe(422);
    expect((await bad.json()).error).toMatch(/нет этапа «Замер»/);
    const [still] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(still.stage).toBe("new");
    const prev = await GET(new Request(`http://x/api?stage=measure`), ctx(o.id));
    expect((await prev.json()).allowed).toBe(false);
    expect((await PATCH(json({ stage: "cancelled" }, "PATCH"), ctx(o.id))).status).toBe(200);
    expect((await PATCH(json({ note: "x" }, "PATCH"), ctx("abc"))).status).toBe(404);
  });

  it("manual 'sent' mark is written to the order history; warnings for debt on close", async () => {
    const { PATCH, GET } = await import("@/app/api/orders/[id]/route");
    const c = await contact();
    const o = await mkOrder(c.id, { total: "400", paid: "100", measureAt: new Date(Date.now() + 86_400_000) });
    const w = await (await GET(new Request("http://x/api?stage=done"), ctx(o.id))).json();
    expect(w.warnings.join(" ")).toMatch(/остатком 300/);
    const r = await PATCH(json({ stage: "measure", manual: { how: "sent", text: "Записали замер" } }, "PATCH"), ctx(o.id));
    expect(r.status).toBe(200);
    const acts = await D().select().from(S().activities).where(eq(S().activities.contactId, c.id));
    expect(acts.some((a) => /отправлено вручную/.test(a.text) && /Записали замер/.test(a.text))).toBe(true);
    const msgs = await D().select().from(S().messages);
    expect(msgs.filter((m) => m.delivery === "failed")).toHaveLength(0); // no ghost "failed" WhatsApp message
  });

  it("creating an order for a missing contact is 404, not a broken order page", async () => {
    const { POST } = await import("@/app/api/orders/route");
    const r = await POST(json({ kind: "sewing", contactId: "00000000-0000-4000-8000-000000000000", address: "x" }));
    expect(r.status).toBe(404);
    const ok = await POST(json({ kind: "cleaning", contact: { name: "Новый Клиент", phone: "+37128880000" }, address: "Улица 1", pickupAt: "2026-11-20T10:00", measureAt: "2026-11-20T11:00" }));
    expect(ok.status).toBe(200);
    const { order } = await ok.json();
    expect(order.stage).toBe("pickup"); // cleaning: pickup date decides, measure date is ignored for the stage
  });
});

describe("finance (B5) and overview revenue", () => {
  it("debts sum equals the sum of order balances; revenue = payments without voided; CSV has BOM and escapes formulas", async () => {
    const fin = await import("@/lib/finance");
    const ov = await import("@/lib/overview");
    await D().execute((await import("drizzle-orm")).sql`truncate payments, orders, quotes restart identity cascade`);
    const c = await contact({ name: "=SUM(A1) Клиент" });
    const o1 = await mkOrder(c.id, { total: "1000", stage: "delivery" });
    const o2 = await mkOrder(c.id, { total: "500", stage: "in_work" });
    const o3 = await mkOrder(c.id, { total: "300", stage: "cancelled" });
    await pay.recordPayment({ orderId: o1.id, amountCents: 40000, kind: "prepay", clientKey: "f1-aaaaaaa" });
    const p2 = await pay.recordPayment({ orderId: o2.id, amountCents: 99999, clientKey: "f2-aaaaaaa" });
    await pay.voidPayment(p2.payment.id, { reason: "опечатка" });
    await pay.recordPayment({ orderId: o2.id, amountCents: 5000, method: "card", clientKey: "f3-aaaaaaa" });
    const rows = await fin.debts();
    expect(rows.map((r) => r.orderId).sort()).toEqual([o1.id, o2.id].sort());
    expect(rows.reduce((s, r) => s + r.debtCents, 0)).toBe(60000 + 45000);
    expect(rows.find((r) => r.orderId === o1.id)!.late).toBe(true);
    expect(rows.find((r) => r.orderId === o3.id)).toBeUndefined();
    const { from, to } = fin.monthBounds();
    const pays = await fin.paymentsInPeriod({ from, to, includeVoided: true });
    expect(pays).toHaveLength(3);
    expect(fin.revenueCents(pays)).toBe(45000);
    const k = await ov.kpis(["homestory"], from, to);
    expect(k.homestory.revenue).toBe(450);
    const rec = await ov.receivables();
    expect(rec.cents).toBe(105000);
    expect(rec.lateCents).toBe(60000);
    const csv = fin.paymentsCsv(pays);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv).toContain("'=SUM(A1)");
    expect(csv).toContain("Отменён: опечатка");
    const byMethod = fin.totalsByMethod(pays);
    expect(byMethod.find((m) => m.method === "card")!.cents).toBe(5000);
  });

  it("finance CSV export is owner-only", async () => {
    const { GET } = await import("@/app/api/finance/export/route");
    const ok = await GET(new Request("http://x/api/finance/export?kind=payments"));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toMatch(/text\/csv/);
    const saved = cookieValue;
    const [ed] = await D().insert(S().users).values({ email: "ed@test.local", name: "Ed", passwordHash: "x", role: "editor" }).returning();
    cookieValue = await new SignJWT({ userId: ed.id, role: "editor", name: "Ed" }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars"));
    expect((await GET(new Request("http://x/api/finance/export?kind=payments"))).status).toBe(403);
    cookieValue = saved;
  });
});

describe("catalog and company settings (B6, B7)", () => {
  it("archived item disappears from the active list but stays in old quotes; prepay change affects new quotes only", async () => {
    const items = await import("@/app/api/price-items/route");
    const one = await import("@/app/api/price-items/[id]/route");
    const company = await import("@/app/api/finance/company/route");
    const { setSetting, getSetting, resetSetting } = await import("@/lib/settings");
    const created = await (await items.POST(json({ group: "Ткани", name: "Лён белый", unit: "м", price: "18,50" }))).json();
    expect(created.item.price).toBe("18.50");
    const c = await contact();
    const o = await mkOrder(c.id);
    const q = await quote.createQuote(o.id);
    await quote.updateDraft(q.id, { lines: [{ title: "Лён белый", qty: 4, unit: "м", price: 18.5 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "", language: "ru", validUntil: null });
    await quote.sendQuote(q.id);
    await one.PATCH(json({ active: false }, "PATCH"), ctx(created.item.id));
    const list = await (await items.GET(new Request("http://x/api/price-items"))).json();
    expect(list.items.find((i: { id: string }) => i.id === created.item.id)).toBeUndefined();
    const all = await (await items.GET(new Request("http://x/api/price-items?all=1"))).json();
    expect(all.items.find((i: { id: string }) => i.id === created.item.id).active).toBe(false);
    await one.PATCH(json({ price: "99" }, "PATCH"), ctx(created.item.id));
    expect((await quote.getQuote(q.id)).lines[0].price).toBe(18.5); // snapshot
    const bad = await items.POST(json({ name: "", price: "1" }));
    expect(bad.status).toBe(400);

    await setSetting("homestory.prepayPercent", 30);
    const o2 = await mkOrder(c.id);
    expect(Number((await quote.createQuote(o2.id)).prepayPercent)).toBe(30);
    expect(Number((await quote.getQuote(q.id)).prepayPercent)).toBe(50);
    await resetSetting("homestory.prepayPercent");

    const badIban = await company.PUT(json({ company: { name: "SIA Test", regNo: "1", vatNo: "", address: "Rīga", phone: "", email: "", iban: "123", bank: "", showBank: true } }, "PUT"));
    expect(badIban.status).toBe(400);
    const ok = await company.PUT(json({ company: { name: "SIA Test", regNo: "4000", vatNo: "LV4000", address: "Rīga", phone: "+371", email: "a@b.lv", iban: "LV80BANK0000435195001", bank: "Bank", showBank: false }, vat: { mode: "included", rate: 21, showLine: true } }, "PUT"));
    expect(ok.status).toBe(200);
    expect((await getSetting("homestory.company")).name).toBe("SIA Test");
  });
});
