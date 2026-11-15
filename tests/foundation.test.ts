import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
process.env.ALTEGIO_PARTNER_TOKEN = "T";
process.env.ALTEGIO_COMPANY_ID = "1";
process.env.ALTEGIO_BASE_URL = "https://altegio.test/api/v1";
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

import * as money from "@/lib/money";
import * as time from "@/lib/time";
import * as csv from "@/lib/csv";

let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/crm/service");

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  svc = await import("@/lib/crm/service");
});
afterAll(async () => { await dbm.closeDb(); });

const D = () => dbm.db();
const S = () => dbm.schema;

async function contact(name = "Тест", phone = "+37120000000") {
  const [c] = await D().insert(S().contacts).values({ name, phone, businesses: ["homestory", "polar"] }).returning();
  return c;
}
async function order(contactId: string, total = "1000") {
  const [o] = await D().insert(S().orders).values({ number: Math.floor(Math.random() * 1e6) + 2000, kind: "sewing", contactId, total }).returning();
  return o;
}

// ------------------------------------------------------------------ 0.2 money
describe("money", () => {
  it("parses typed amounts", () => {
    expect(money.parseMoney("1 240,50")).toBe(124050);
    expect(money.parseMoney("1240.5")).toBe(124050);
    expect(money.parseMoney("1.240,50")).toBe(124050);
    expect(money.parseMoney("1.240")).toBe(124000);
    expect(money.parseMoney("620")).toBe(62000);
    expect(money.parseMoney("€ 12,3")).toBe(1230);
    expect(money.parseMoney("0,005")).toBe(1);
    expect(money.parseMoney("-5,50")).toBe(-550);
    expect(money.parseMoney("abc")).toBeNull();
    expect(money.parseMoney("")).toBeNull();
    expect(money.parseMoney("1,2,3x")).toBeNull();
  });
  it("converts to/from decimal strings without float drift", () => {
    expect(money.toCents("19.99")).toBe(1999);
    expect(money.toCents("0.1")).toBe(10);
    expect(money.toCents(1.005)).toBe(101);
    expect(money.toCents("-3.50")).toBe(-350);
    expect(money.centsToDecimal(5)).toBe("0.05");
    expect(money.centsToDecimal(-1234)).toBe("-12.34");
    expect(money.toCents(money.centsToDecimal(99999999))).toBe(99999999);
  });
  it("formats and splits VAT", () => {
    expect(money.fmtMoney(124050)).toBe("1 240,50 €");
    expect(money.fmtMoney(100000)).toBe("1 000 €");
    expect(money.splitVat(12100, 21)).toEqual({ net: 10000, vat: 2100, gross: 12100 });
    const s = money.splitVat(9999, 21);
    expect(s.net + s.vat).toBe(9999);
  });
  it("property: quote totals equal a BigInt reference (±0 cents), VAT included/excluded stay consistent", () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const refDiv = (n: bigint, d: bigint) => (2n * n + d) / (2n * d); // half up for non-negative
    for (let i = 0; i < 2000; i++) {
      const lines = Array.from({ length: 1 + Math.floor(rnd() * 6) }, () => ({ qty: Math.round(rnd() * 400) / 2 / 10, price: Math.floor(rnd() * 500_00) }));
      const disc = [0, 5, 10, 12.5, 18, 33.33][Math.floor(rnd() * 6)];
      const prepay = [0, 30, 50][Math.floor(rnd() * 3)];
      const t = money.quoteTotals({ lines, discountPercent: disc, prepayPercent: prepay, vat: { mode: "included", rate: 21 } });
      const sub = lines.reduce((s, l) => s + refDiv(BigInt(Math.round(l.qty * 1000)) * BigInt(l.price), 1000n), 0n);
      const discount = refDiv(sub * BigInt(Math.round(disc * 100)), 10000n);
      const total = sub - discount;
      expect(BigInt(t.subtotal)).toBe(sub);
      expect(BigInt(t.discount)).toBe(discount);
      expect(BigInt(t.total)).toBe(total);
      expect(BigInt(t.prepay)).toBe(refDiv(total * BigInt(Math.round(prepay * 100)), 10000n));
      expect(t.prepay + t.balance).toBe(t.total);
      expect(t.vat!.net + t.vat!.vat).toBe(t.total);
      const ex = money.quoteTotals({ lines, discountPercent: disc, vat: { mode: "excluded", rate: 21 } });
      expect(ex.total).toBe(ex.vat!.net + ex.vat!.vat);
      expect(Number.isInteger(ex.total)).toBe(true);
    }
  });
});

// ------------------------------------------------------------------ 0.3 settings
describe("settings", () => {
  it("returns defaults without rows, overrides after set, caches and invalidates", async () => {
    const { getSetting, setSetting, resetSetting } = await import("@/lib/settings");
    expect(await getSetting("homestory.prepayPercent")).toBe(50);
    expect(await getSetting("homestory.quoteValidDays")).toBe(14);
    expect((await getSetting("homestory.vat")).mode).toBe("included");
    expect((await getSetting("polar.resources")).map((r) => r.key)).toEqual(["cold", "sauna", "breath"]);
    expect((await getSetting("sendingWindow"))).toEqual({ fromHour: 9, toHour: 20 });
    await setSetting("homestory.prepayPercent", 30);
    expect(await getSetting("homestory.prepayPercent")).toBe(30);
    await setSetting("homestory.prepayPercent", 40); // upsert on the same key
    expect(await getSetting("homestory.prepayPercent")).toBe(40);
    const rows = await D().select().from(S().settings);
    expect(rows.filter((r) => r.key === "homestory.prepayPercent")).toHaveLength(1);
    // partial object overrides keep the other defaults
    await setSetting("homestory.vat", { mode: "off" } as never);
    expect(await getSetting("homestory.vat")).toEqual({ mode: "off", rate: 21, showLine: true });
    await resetSetting("homestory.prepayPercent");
    expect(await getSetting("homestory.prepayPercent")).toBe(50);
  });
});

// ------------------------------------------------------------------ 0.4 time
describe("time", () => {
  it("parseRigaLocal ignores the device zone and handles DST", () => {
    expect(time.parseRigaLocal("2026-11-20T14:00").toISOString()).toBe("2026-11-20T12:00:00.000Z"); // EET +2
    expect(time.parseRigaLocal("2026-07-20T14:00").toISOString()).toBe("2026-07-20T11:00:00.000Z"); // EEST +3
    expect(time.parseRigaLocal("2026-11-20").toISOString()).toBe("2026-11-19T22:00:00.000Z");
    expect(time.parseRigaLocal("2026-03-29T04:00").toISOString()).toBe("2026-03-29T01:00:00.000Z"); // after the spring jump
    expect(time.parseRigaLocal("2026-11-20T14:00:00+01:00").toISOString()).toBe("2026-11-20T13:00:00.000Z"); // explicit instant stays
    expect(() => time.parseRigaLocal("2026-02-31T10:00")).toThrow();
    expect(() => time.parseRigaLocal("nonsense")).toThrow();
  });
  it("same result when the process runs in another zone", () => {
    const old = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try { expect(time.parseRigaLocal("2026-11-20T14:00").toISOString()).toBe("2026-11-20T12:00:00.000Z"); } finally { process.env.TZ = old; }
  });
  it("addRigaDays keeps the local clock across DST changes", () => {
    // 2026: DST starts Sun 29 Mar, ends Sun 25 Oct
    const a = time.parseRigaLocal("2026-03-28T10:00");
    expect(time.addRigaDays(a, 1).toISOString()).toBe(time.parseRigaLocal("2026-03-29T10:00").toISOString());
    expect(time.addRigaDays(a, 1).getTime() - a.getTime()).toBe(23 * 3600_000);
    const b = time.parseRigaLocal("2026-10-24T10:00");
    expect(time.addRigaDays(b, 1).getTime() - b.getTime()).toBe(25 * 3600_000);
    expect(time.addRigaDays(time.parseRigaLocal("2026-01-01T10:00"), 330).toISOString()).toBe(time.parseRigaLocal("2026-11-27T10:00").toISOString());
    expect(time.addRigaDays(time.parseRigaLocal("2026-03-31T10:00"), -3).toISOString()).toBe(time.parseRigaLocal("2026-03-28T10:00").toISOString());
  });
  it("nextSendingTime moves out-of-window instants to 09:00 Riga", () => {
    const inside = time.parseRigaLocal("2026-11-20T14:00");
    expect(time.nextSendingTime(inside)).toBe(inside);
    expect(time.nextSendingTime(time.parseRigaLocal("2026-11-20T21:30")).toISOString()).toBe(time.parseRigaLocal("2026-11-21T09:00").toISOString());
    expect(time.nextSendingTime(time.parseRigaLocal("2026-11-20T03:10")).toISOString()).toBe(time.parseRigaLocal("2026-11-20T09:00").toISOString());
    expect(time.nextSendingTime(time.parseRigaLocal("2026-11-20T20:00")).toISOString()).toBe(time.parseRigaLocal("2026-11-21T09:00").toISOString());
    expect(time.nextSendingTime(time.parseRigaLocal("2026-03-28T22:00")).toISOString()).toBe(time.parseRigaLocal("2026-03-29T09:00").toISOString()); // across DST
  });
});

// ------------------------------------------------------------------ 0.6 events
describe("events", () => {
  it("emit without handlers is a no-op; handlers run; a throwing handler does not break the producer", async () => {
    const ev = await import("@/lib/crm/events");
    await expect(ev.emit("quote_sent", { quoteId: "q" })).resolves.toBeUndefined();
    const seen: string[] = [];
    const off = ev.on("quote_sent", (p) => { seen.push(p.quoteId); });
    ev.on("quote_sent", () => { throw new Error("boom"); });
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await ev.emit("quote_sent", { quoteId: "a" });
    expect(seen).toEqual(["a"]);
    off();
    await ev.emit("quote_sent", { quoteId: "b" });
    expect(seen).toEqual(["a"]);
    err.mockRestore();
    ev.clearHandlers();
  });
});

// ------------------------------------------------------------------ 0.5 payments / stats
describe("payments", () => {
  it("double call with the same clientKey creates one row and one recompute", async () => {
    const { recordPayment } = await import("@/lib/crm/payments");
    const c = await contact("Платёж", "+37120000101");
    const o = await order(c.id, "1000");
    const a = await recordPayment({ orderId: o.id, amountCents: 50000, kind: "prepay", method: "transfer", clientKey: "k1" });
    const b = await recordPayment({ orderId: o.id, amountCents: 50000, kind: "prepay", method: "transfer", clientKey: "k1" });
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(true);
    expect(b.payment.id).toBe(a.payment.id);
    // concurrent double click
    await Promise.all([1, 2, 3].map(() => recordPayment({ orderId: o.id, amountCents: 10000, clientKey: "k2" })));
    const rows = await D().select().from(S().payments).where(eq(S().payments.orderId, o.id));
    expect(rows).toHaveLength(2);
    const [o2] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(o2.paid).toBe("600.00");
    expect(o2.prepaid).toBe("500.00");
    const [c2] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(c2.ltv).toBe("600.00");
    const acts = await D().select().from(S().activities).where(eq(S().activities.contactId, c.id));
    expect(acts.filter((x) => x.kind === "payment")).toHaveLength(2);
  });
  it("void excludes the payment from every sum; refund is negative; validation", async () => {
    const { recordPayment, voidPayment, PaymentError } = await import("@/lib/crm/payments");
    const c = await contact("Void", "+37120000102");
    const o = await order(c.id, "700");
    const typo = (await recordPayment({ orderId: o.id, amountCents: 620000, clientKey: "t1" })).payment; // 6200 instead of 620
    await expect(voidPayment(typo.id, { reason: " " })).rejects.toThrow(PaymentError);
    await voidPayment(typo.id, { reason: "опечатка" });
    await voidPayment(typo.id, { reason: "опечатка" }); // second time is a no-op
    await recordPayment({ orderId: o.id, amountCents: 62000, clientKey: "t2" });
    await recordPayment({ orderId: o.id, amountCents: 2000, kind: "refund", clientKey: "t3" });
    const [o2] = await D().select().from(S().orders).where(eq(S().orders.id, o.id));
    expect(o2.paid).toBe("600.00");
    const [c2] = await D().select().from(S().contacts).where(eq(S().contacts.id, c.id));
    expect(c2.ltv).toBe("600.00");
    const [v] = await D().select().from(S().payments).where(eq(S().payments.id, typo.id));
    expect(v.voidedAt).not.toBeNull();
    expect(v.voidReason).toBe("опечатка");
    await expect(recordPayment({ orderId: o.id, amountCents: 0 })).rejects.toThrow(PaymentError);
    await expect(recordPayment({ orderId: o.id, amountCents: 10.5 })).rejects.toThrow(PaymentError);
    await expect(recordPayment({ amountCents: 100 })).rejects.toThrow("клиент");
  });
  it("emits payment_recorded once per new payment", async () => {
    const ev = await import("@/lib/crm/events");
    const { recordPayment } = await import("@/lib/crm/payments");
    const got: number[] = [];
    ev.on("payment_recorded", (p) => { got.push(p.amountCents); });
    const c = await contact("Событие", "+37120000103");
    await recordPayment({ contactId: c.id, business: "polar", amountCents: 3500, clientKey: "e1" });
    await recordPayment({ contactId: c.id, business: "polar", amountCents: 3500, clientKey: "e1" });
    expect(got).toEqual([3500]);
    ev.clearHandlers();
  });
  it("ltv is not doubled when an Altegio booking and a payment cover the same visit", async () => {
    const { recordPayment } = await import("@/lib/crm/payments");
    const { recomputeContactStats } = await import("@/lib/crm/stats");
    const c = await contact("Polar LTV", "+37120000104");
    await D().insert(S().bookings).values([
      { id: "alt1", startsAt: new Date(Date.now() - 86400_000), contactId: c.id, status: "attended", amount: "35.00" },
      { id: "alt2", startsAt: new Date(Date.now() - 2 * 86400_000), contactId: c.id, status: "attended", amount: "25.00" },
      { id: "m_x", startsAt: new Date(Date.now() - 3 * 86400_000), contactId: c.id, status: "attended", amount: "99.00", origin: "manual" },
    ]);
    expect((await recomputeContactStats(c.id)).ltvCents).toBe(6000); // manual booking amount is ignored
    await recordPayment({ contactId: c.id, business: "polar", bookingId: "alt1", amountCents: 3500, clientKey: "b1" });
    const s = await recomputeContactStats(c.id);
    expect(s.ltvCents).toBe(6000); // 35 paid + 25 from Altegio only for alt2
    expect(s.visits).toBe(3);
    await recordPayment({ contactId: c.id, business: "polar", bookingId: "m_x", amountCents: 4000, clientKey: "b2" });
    expect((await recomputeContactStats(c.id)).ltvCents).toBe(10000);
  });
});

// ------------------------------------------------------------------ sync.ts (0.5 + section 6)
describe("Altegio sync keeps manual fields", () => {
  it("does not overwrite manual columns / rows and counts ltv via stats", async () => {
    const sync = await import("@/lib/sync");
    const start = new Date(Date.now() - 86400_000).toISOString();
    const rec = (id: number, extra: object = {}) => ({ id, datetime: start, attendance: 1, services: [{ title: "Купель", cost_to_pay: 30 }], client: { id: 9, name: "Sync Клиент", phone: "+37120000105" }, ...extra });
    sync.setSyncFetch((async () => new Response(JSON.stringify({ success: true, data: [rec(777)] }))) as typeof fetch);
    await sync.syncAltegio(30, 14);
    const [b1] = await D().select().from(S().bookings).where(eq(S().bookings.id, "777"));
    expect(b1.origin).toBe("altegio");
    // a manager enriches it and adds a manual booking for the same contact
    await D().update(S().bookings).set({ resourceKey: "cold", guests: 3, endsAt: new Date(), serviceKey: "cold" }).where(eq(S().bookings.id, "777"));
    await D().insert(S().bookings).values({ id: "m_abc", startsAt: new Date(Date.now() + 3600_000), origin: "manual", status: "booked", resourceKey: "sauna", guests: 2, contactId: b1.contactId });
    sync.setSyncFetch((async () => new Response(JSON.stringify({ success: true, data: [rec(777, { attendance: -1 })] }))) as typeof fetch);
    await sync.syncAltegio(30, 14);
    const [b2] = await D().select().from(S().bookings).where(eq(S().bookings.id, "777"));
    expect(b2.status).toBe("no_show"); // Altegio fields do update
    expect(b2.resourceKey).toBe("cold");
    expect(b2.guests).toBe(3);
    expect(b2.serviceKey).toBe("cold");
    expect(b2.endsAt).not.toBeNull();
    const [m] = await D().select().from(S().bookings).where(eq(S().bookings.id, "m_abc"));
    expect(m.status).toBe("booked");
    expect(m.origin).toBe("manual");
    // an Altegio record that collides with a manual row id must not touch it
    await D().update(S().bookings).set({ origin: "manual" }).where(eq(S().bookings.id, "777"));
    sync.setSyncFetch((async () => new Response(JSON.stringify({ success: true, data: [rec(777, { attendance: 1 })] }))) as typeof fetch);
    await sync.syncAltegio(30, 14);
    const [b3] = await D().select().from(S().bookings).where(eq(S().bookings.id, "777"));
    expect(b3.status).toBe("no_show");
  });
});

// ------------------------------------------------------------------ 0.7 service
describe("service", () => {
  it("moveOrder sets completedAt on done and clears it on reopen", async () => {
    const c = await contact("Заказ", "+37120000106");
    const o = await order(c.id);
    expect(o.completedAt).toBeNull();
    const r = await svc.moveOrder(o.id, "done");
    expect(r.order.completedAt).not.toBeNull();
    const r2 = await svc.moveOrder(o.id, "ready");
    expect(r2.order.completedAt).toBeNull();
  });
  it("preferredConversation never picks a phone/web (manual) conversation and ranks unknown channels last", async () => {
    const c = await contact("Диалоги", "+37120000107");
    const mk = (channel: "phone" | "web" | "whatsapp" | "altegio", ext: string, mins: number) => D().insert(S().conversations)
      .values({ business: "homestory", channel, externalId: ext, contactId: c.id, lastMessageAt: new Date(Date.now() - mins * 60_000) });
    await mk("phone", `manual:${c.id}:phone`, 1);
    await mk("web", `manual:${c.id}:web`, 2);
    expect(await svc.preferredConversation(c.id, "homestory")).toBeNull();
    await mk("altegio", "alt-1", 3);
    expect((await svc.preferredConversation(c.id, "homestory"))?.channel).toBe("altegio");
    await mk("whatsapp", "37120000107", 4);
    expect((await svc.preferredConversation(c.id, "homestory"))?.channel).toBe("whatsapp");
  });
});

// ------------------------------------------------------------------ 0.8 auth / middleware
describe("auth", () => {
  const token = async (userId: string, pv?: string) => new SignJWT({ userId, role: "editor", name: "X", pv }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("30d")
    .sign(new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars"));

  it("a deactivated user with a live JWT gets no session", async () => {
    const auth = await import("@/lib/auth");
    const [u] = await D().insert(S().users).values({ email: "staff@example.com", passwordHash: await auth.hashPassword("secret-pass-1"), role: "editor" }).returning();
    const t = await token(u.id, auth.passwordVersion(u.passwordHash));
    expect((await auth.readSessionToken(t))?.userId).toBe(u.id);
    await D().update(S().users).set({ active: false }).where(eq(S().users.id, u.id));
    expect(await auth.readSessionToken(t)).toBeNull();
    expect(await auth.verifyLogin("staff@example.com", "secret-pass-1")).toBeNull();
    await D().update(S().users).set({ active: true }).where(eq(S().users.id, u.id));
    expect(await auth.verifyLogin("staff@example.com", "secret-pass-1")).not.toBeNull();
  });
  it("middleware: /q/x is public, /receipt/x and /api need a cookie", async () => {
    const { middleware } = await import("@/middleware");
    const req = (p: string) => new NextRequest(`https://polar.example.com${p}`);
    expect((await middleware(req("/q/abc"))).headers.get("x-middleware-rewrite")).toContain("/q-legacy/abc"); // 4A: the legacy quote link is public (rewritten)
    const r = await middleware(req("/receipt/abc"));
    expect(r.status).toBe(307);
    expect(r.headers.get("location")).toContain("/login");
    expect((await middleware(req("/api/orders/1"))).status).toBe(401);
  });
});

// ------------------------------------------------------------------ 0.11 csv
describe("csv", () => {
  const rows = [["Имя", "Телефон", "Город", "Формула"], ["Анна Ūdra", "+37126114502", "Rīga; Mežaparks", "=SUM(A1)"], ["Žanis \"Zvans\" Ķirsis", "29331877", "a\nb", "@cmd"], ["Ольга", "", "Ādaži", "-5"]];
  it("round-trips Cyrillic, Latvian diacritics, quotes and newlines; export has BOM, ; and escapes formulas", () => {
    const out = csv.toCsv(rows.slice(1), { headers: rows[0] });
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out).toContain("\r\n");
    expect(out).toContain("'=SUM(A1)");
    expect(out).toContain("'@cmd");
    expect(out).not.toMatch(/;=SUM/);
    const p = csv.parseCsv(out);
    expect(p.delimiter).toBe(";");
    expect(p.headers).toEqual(rows[0]);
    expect(p.rows).toEqual(rows.slice(1)); // apostrophes are removed on import
  });
  it("numbers are not treated as formulas and use a decimal comma", () => {
    expect(csv.toCsv([["a", -5.5, 12]])).toBe("﻿a;-5,5;12\r\n");
  });
  it("auto-detects delimiter and encoding", () => {
    const comma = csv.parseCsv("name,phone\nAnna,+371\n\"B, C\",2\n");
    expect(comma.delimiter).toBe(",");
    expect(comma.rows[1]).toEqual(["B, C", "2"]);
    expect(csv.parseCsv("a\tb\n1\t2").delimiter).toBe("\t");
    const text = "Имя;Город\nМарина;Rīga\n";
    const utf8 = new TextEncoder().encode(text);
    expect(csv.parseCsv(utf8).rows[0]).toEqual(["Марина", "Rīga"]);
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
    const pb = csv.parseCsv(bom);
    expect(pb.encoding).toBe("utf-8-bom");
    expect(pb.headers[0]).toBe("Имя");
    // windows-1251 (Cyrillic) and windows-1257 (Latvian) files
    const cp1251 = Uint8Array.from("Имя;Город\nМарина;Москва\n", (ch) => { const c = ch.charCodeAt(0); return c >= 0x410 && c <= 0x44f ? c - 0x350 : c; });
    const p1251 = csv.parseCsv(cp1251);
    expect(p1251.encoding).toBe("windows-1251");
    expect(p1251.rows[0]).toEqual(["Марина", "Москва"]);
    const map1257: Record<string, number> = { "ā": 0xe2, "ē": 0xe7, "č": 0xe8, "ģ": 0xeb, "ī": 0xee, "ķ": 0xed, "ļ": 0xef, "š": 0xf0, "ņ": 0xf2, "ū": 0xfb, "ž": 0xfe, "Ž": 0xde };
    const cp1257 = Uint8Array.from("Vārds;Pilsēta\nŽanis;Rīga\n", (ch) => map1257[ch] ?? ch.charCodeAt(0));
    const p1257 = csv.parseCsv(cp1257);
    expect(p1257.encoding).toBe("windows-1257");
    expect(p1257.headers).toEqual(["Vārds", "Pilsēta"]);
    expect(p1257.rows[0][1]).toBe("Rīga");
  });
  it("parseCsvObjects maps headers", () => {
    expect(csv.parseCsvObjects("a;b\n1;2\n3\n").records).toEqual([{ a: "1", b: "2" }, { a: "3", b: "" }]);
  });
});

// ------------------------------------------------------------------ 0.1 schema smoke
describe("schema", () => {
  it("unique task refKey, nullable refKey allowed many times", async () => {
    const mk = (refKey: string | null) => D().insert(S().tasks).values({ title: "t", refKey });
    await mk(null); await mk(null);
    await mk("auto:1");
    await expect(mk("auto:1")).rejects.toThrow();
  });
});
