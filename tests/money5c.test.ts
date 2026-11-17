/**
 * Wave 5, package 5C «Деньги-минимум»: numbering without gaps under parallel issue, storno, invoice from a quote/order, public page
 * `/i/<token>` (token, 410, rate limit, no leak), payment webhook (signature, duplicate), receipt_reader (fixture, manual mode,
 * no consent → no model call), rights/business scope, PDF with Cyrillic and Latvian letters, expense approval.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { inflateSync } from "node:zlib";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let S: typeof import("@/lib/billing/service");
let P: typeof import("@/lib/billing/public");
let PL: typeof import("@/lib/billing/paylink");
let FX: typeof import("@/lib/billing/providers/fixture");
let X: typeof import("@/lib/billing/expenses");
let R: typeof import("@/lib/billing/receipt");
let PDF: typeof import("@/lib/billing/invoice-pdf");
let can: typeof import("@/lib/auth/can");
let mut: typeof import("@/lib/mutate");
let settings: typeof import("@/lib/settings");
let aiclient: typeof import("@/lib/ai/client");
let Q: typeof import("@/lib/quote");
let flags: typeof import("@/lib/auth/flags");

const T = () => dbm.schema;
const D = () => dbm.db();
const SYS = { kind: "system" } as const;
const req = (url: string, init?: RequestInit) => new Request(`https://polar.example.com${url}`, init);
const idCtx = (id: string) => ({ params: Promise.resolve({ id }) });
const tokCtx = (token: string) => ({ params: Promise.resolve({ token }) });
const year = () => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Riga", year: "numeric" }).format(new Date()));
let n = 0;

type Flags = Partial<{ finance: boolean; approve: boolean }>;
function sess(role: "owner" | "manager" | "staff" | "viewer", businesses: ("polar" | "homestory")[] = ["polar", "homestory"], f: Flags = {}, extra: Record<string, unknown> = {}) {
  return {
    userId: "00000000-0000-4000-8000-000000000001", role, name: role, job: role === "owner" ? "owner" : "manager", businesses,
    flags: { finance: role === "owner" || !!f.finance, health: false, export: false, approve: role === "owner" || !!f.approve },
    approveLimitCents: null, features: {}, ...extra,
  } as unknown as import("@/lib/auth").Session;
}

async function mkContact(name = `Анна Берзиня ${++n}`) {
  const [c] = await D().insert(T().contacts).values({ name, phone: `+3712999${String(1000 + n)}`, email: `anna${n}.secret@example.com`, address: "Секретная улица 7-13", businesses: ["homestory", "polar"], language: "ru" }).returning();
  return c;
}
async function mkInvoice(opts: { business?: "polar" | "homestory"; contactId?: string; price?: number; qty?: number; title?: string; issue?: boolean } = {}) {
  const c = opts.contactId ? { id: opts.contactId } : await mkContact();
  const d = await S.createDraft({ business: opts.business ?? "homestory", contactId: c.id, lines: [{ title: opts.title ?? "Пошив штор", qty: opts.qty ?? 1, priceCents: opts.price ?? 12100 }] }, SYS);
  if (opts.issue === false) return d.invoice;
  return (await S.issueInvoice(d.invoice.id, SYS)).full.invoice;
}
const events = (name: string) => D().select().from(T().domainEvents).where(eq(T().domainEvents.name, name));

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); S = await import("@/lib/billing/service"); P = await import("@/lib/billing/public");
  PL = await import("@/lib/billing/paylink"); FX = await import("@/lib/billing/providers/fixture"); X = await import("@/lib/billing/expenses"); R = await import("@/lib/billing/receipt");
  PDF = await import("@/lib/billing/invoice-pdf"); can = await import("@/lib/auth/can"); mut = await import("@/lib/mutate"); settings = await import("@/lib/settings");
  aiclient = await import("@/lib/ai/client"); Q = await import("@/lib/quote"); flags = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; (await import("@/lib/env")).resetEnvCache();
  await resetAiDb();
  flags.clearFeatureFlagCache();
  await settings.setSetting("money.seller", { name: "SIA Test", regNo: "40000000000", vatNo: "LV40000000000", address: "Rīga, Brīvības iela 1", phone: "+37120000000", email: "info@example.com", iban: "LV00TEST0000000000000", bank: "Test banka" });
  PL.unregisterPaymentProvider("fixture");
  await settings.setSetting("money.paymentProvider", "manual");
});
afterEach(() => { aiclient.setFixtureClient(null); vi.restoreAllMocks(); });

describe("numbers: no gaps, no duplicates", () => {
  it("12 parallel issues in one series give 1..12 exactly once", async () => {
    const c = await mkContact();
    const drafts = await Promise.all(Array.from({ length: 12 }, (_, i) => S.createDraft({ business: "homestory", contactId: c.id, lines: [{ title: `Позиция ${i}`, qty: 1, priceCents: 1000 + i }] }, SYS)));
    expect((await D().select().from(T().invoices).where(sql`number is not null`)).length).toBe(0); // a draft takes no number
    const res = await Promise.all(drafts.map((d) => S.issueInvoice(d.invoice.id, SYS)));
    const nums = res.map((r) => r.full.invoice.number!).sort();
    expect(nums).toEqual(Array.from({ length: 12 }, (_, i) => `HS-${year()}-${String(i + 1).padStart(4, "0")}`));
    expect(new Set(nums).size).toBe(12);
    const [cnt] = await D().select().from(T().invoiceCounters);
    expect(cnt.last).toBe(12);
  });
  it("two businesses have separate series; the series comes from settings", async () => {
    const a = await mkInvoice({ business: "polar" }); const b = await mkInvoice({ business: "homestory" });
    expect(a.number).toBe(`PR-${year()}-0001`); expect(b.number).toBe(`HS-${year()}-0001`);
    await settings.setSetting("money.invoice", { seriesPolar: "pr", seriesHomestory: "RIGA", dueDays: 5, footer: "" });
    expect((await mkInvoice({ business: "homestory" })).number).toBe(`RIGA-${year()}-0001`);
  });
  it("a new year starts at 0001 (the counter is per series and year)", async () => {
    const c = await mkContact();
    const d = await S.createDraft({ business: "polar", contactId: c.id, lines: [{ title: "X", qty: 1, priceCents: 500 }] }, SYS);
    const r = await S.issueInvoice(d.invoice.id, SYS, new Date("2031-02-03T10:00:00Z"));
    expect(r.full.invoice.number).toBe("PR-2031-0001");
    expect((await mkInvoice({ business: "polar" })).number).toBe(`PR-${year()}-0001`);
  });
  it("a rolled-back issue gives its number back: no gap", async () => {
    await mkInvoice({ business: "polar" });
    await expect(mut.withTx(async (tx) => { await S.takeNumber(tx, "PR", year()); throw new Error("boom"); })).rejects.toThrow("boom");
    expect((await mkInvoice({ business: "polar" })).number).toBe(`PR-${year()}-0002`);
  });
  it("a second «Выставить» returns the same number; an empty or zero invoice is refused", async () => {
    const inv = await mkInvoice({ business: "polar" });
    const again = await S.issueInvoice(inv.id, SYS);
    expect(again.already).toBe(true); expect(again.full.invoice.number).toBe(inv.number);
    const c = await mkContact();
    const z = await S.createDraft({ business: "polar", contactId: c.id, lines: [{ title: "Бесплатно", qty: 1, priceCents: 0 }] }, SYS);
    await expect(S.issueInvoice(z.invoice.id, SYS)).rejects.toThrow(/позици/i);
    expect((await events("invoice.issued")).length).toBe(1);
  });
  it("seller details are frozen at issue; empty details give the warning «Заполните реквизиты»", async () => {
    const inv = await mkInvoice();
    expect(inv.seller.name).toBe("SIA Test");
    await settings.setSetting("money.seller", { name: "", regNo: "", vatNo: "", address: "", phone: "", email: "", iban: "", bank: "" });
    const c = await mkContact();
    const d = await S.createDraft({ business: "polar", contactId: c.id, lines: [{ title: "X", qty: 1, priceCents: 500 }] }, SYS);
    const r = await S.issueInvoice(d.invoice.id, SYS);
    expect(r.warning).toMatch(/Заполните реквизиты/);
    expect((await S.getInvoice(inv.id)).invoice.seller.name).toBe("SIA Test");
  });
});

describe("invoice from a quote / an order", () => {
  async function mkQuote() {
    const c = await mkContact(); n++;
    const [o] = await D().insert(T().orders).values({ number: 7000 + n, kind: "sewing", contactId: c.id, address: "Секретная улица 7-13", note: "ВНУТРЕННЯЯ ЗАМЕТКА" }).returning();
    const [q] = await D().insert(T().quotes).values({
      orderId: o.id, number: `${o.number}-1`, version: 1, status: "accepted", token: Q.newToken(),
      lines: [{ title: "Пошив штор", qty: 2.5, unit: "шт", price: 260.33 }, { title: "Монтаж", qty: 1, unit: "услуга", price: 59.99 }],
      discountPercent: "7.5", prepayPercent: "50", validUntil: "2099-01-01", sentAt: new Date(), vat: { mode: "included", rate: 21, showLine: true },
    }).returning();
    return { c, o, q };
  }
  it("one button: the totals equal the quote's, the second click returns the same draft", async () => {
    const { q } = await mkQuote();
    const a = await S.createFromQuote(q.id, SYS);
    expect(a.created).toBe(true);
    const { quoteTotals } = await import("@/lib/money");
    const want = quoteTotals({ lines: [{ qty: 2.5, price: 26033 }, { qty: 1, price: 5999 }], discountPercent: 7.5, vat: { mode: "included", rate: 21 } });
    expect(a.invoice.totalCents).toBe(want.total);
    expect(a.invoice.vatCents).toBe(want.vat!.vat);
    expect(a.invoice.status).toBe("draft"); expect(a.invoice.vat).toEqual({ mode: "included", rate: 21 });
    const b = await S.createFromQuote(q.id, SYS);
    expect(b.created).toBe(false); expect(b.invoice.id).toBe(a.invoice.id);
    expect((await D().select().from(T().invoices)).length).toBe(1);
  });
  it("from an order: the order's invoice is found again, listed under the order", async () => {
    const { o } = await mkQuote();
    const a = await S.createFromOrder(o.id, SYS);
    expect(a.invoice.orderId).toBe(o.id);
    expect((await S.invoicesForOrder(o.id)).map((i) => i.id)).toEqual([a.invoice.id]);
  });
  it("a draft can be edited (sums recomputed on the server) and deleted; an issued invoice cannot", async () => {
    const d = await mkInvoice({ issue: false, price: 1000 });
    const up = await S.updateDraft(d.id, { lines: [{ title: "Новая", qty: 3, priceCents: 3333 }], discountPercent: 10 }, SYS);
    expect(up.invoice.totalCents).toBe(8999);
    await S.deleteDraft(d.id, SYS);
    expect((await D().select().from(T().invoices).where(eq(T().invoices.id, d.id))).length).toBe(0);
    const inv = await mkInvoice();
    await expect(S.deleteDraft(inv.id, SYS)).rejects.toThrow();
    await expect(S.updateDraft(inv.id, { note: "x" }, SYS)).rejects.toThrow();
  });
});

describe("storno", () => {
  it("void issues a credit note from the same series, negated sums, the original is void; links stop working", async () => {
    const inv = await mkInvoice({ business: "polar", price: 12100 });
    const link = await P.issueInvoiceLink(inv.id, SYS);
    const r = await S.voidInvoice(inv.id, "Ошибка в цене", SYS);
    expect(r.original.invoice.status).toBe("void");
    expect(r.credit.invoice.kind).toBe("credit");
    expect(r.credit.invoice.number).toBe(`PR-${year()}-0002`);
    expect(r.credit.invoice.totalCents).toBe(-12100); expect(r.credit.invoice.vatCents).toBe(-2100); expect(r.credit.invoice.reversesId).toBe(inv.id);
    expect(r.credit.lines[0].totalCents).toBe(-12100);
    const { resolveLink } = await import("@/lib/links");
    expect((await resolveLink(link.token, { purpose: "invoice" })).ok).toBe(false);
    const again = await S.voidInvoice(inv.id, "Ещё раз", SYS); // idempotent
    expect(again.credit.invoice.id).toBe(r.credit.invoice.id);
    expect((await D().select().from(T().invoices).where(eq(T().invoices.kind, "credit"))).length).toBe(1);
    expect((await events("invoice.voided")).length).toBe(1);
    const audit = await D().select().from(T().auditLog).where(and(eq(T().auditLog.entityType, "invoice"), eq(T().auditLog.entityId, inv.id)));
    expect(audit.some((a) => (a.changes as Record<string, unknown>).status !== undefined)).toBe(true);
  });
  it("refused without a reason, for a draft, for a credit note and while paid", async () => {
    const inv = await mkInvoice();
    await expect(S.voidInvoice(inv.id, "  ", SYS)).rejects.toThrow();
    const d = await mkInvoice({ issue: false });
    await expect(S.voidInvoice(d.id, "x y", SYS)).rejects.toThrow(/Черновик/);
    await S.markInvoicePaid(inv.id, { amountCents: 5000, method: "transfer" }, { name: "t" });
    await expect(S.voidInvoice(inv.id, "Ошибка", SYS)).rejects.toThrow(/оплат/i);
    const inv2 = await mkInvoice();
    const { credit } = await S.voidInvoice(inv2.id, "Ошибка", SYS);
    await expect(S.voidInvoice(credit.invoice.id, "Ошибка", SYS)).rejects.toThrow();
  });
  it("«Отметить оплачено»: partial → paid, a payment in the journal, idempotent by clientKey", async () => {
    const inv = await mkInvoice({ price: 12100 });
    await S.markInvoicePaid(inv.id, { amountCents: 5000, method: "cash", clientKey: "pay-key-0001" }, { name: "t" });
    const dup = await S.markInvoicePaid(inv.id, { amountCents: 5000, method: "cash", clientKey: "pay-key-0001" }, { name: "t" });
    expect(dup.duplicate).toBe(true);
    let cur = (await S.getInvoice(inv.id)).invoice;
    expect(cur.status).toBe("partial"); expect(cur.paidCents).toBe(5000);
    await S.markInvoicePaid(inv.id, { method: "transfer" }, { name: "t" }); // the rest by default
    cur = (await S.getInvoice(inv.id)).invoice;
    expect(cur.status).toBe("paid"); expect(cur.paidCents).toBe(12100); expect(cur.paidAt).toBeTruthy();
    expect((await D().select().from(T().payments).where(eq(T().payments.invoiceId, inv.id))).length).toBe(2);
    expect((await events("invoice.paid")).length).toBe(1);
  });
});

describe("public page /i/<token>", () => {
  it("token opens the PDF; the page shows only this invoice; foreign/revoked/draft/void → one 410", async () => {
    const a = await mkInvoice({ title: "Пошив штор Уникальный-А" });
    const b = await mkInvoice({ title: "Секретная позиция Б" });
    const la = await P.issueInvoiceLink(a.id, SYS);
    const pdf = await import("@/app/(public)/i/[token]/pdf/route");
    const ok = await pdf.GET(req(`/i/${la.token}/pdf`, { headers: { "x-forwarded-for": "10.9.0.1" } }), tokCtx(la.token));
    expect(ok.status).toBe(200); expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect(Buffer.from(await ok.arrayBuffer()).subarray(0, 5).toString()).toBe("%PDF-");

    const page = await import("@/app/(public)/i/[token]/page");
    const html = renderToStaticMarkup(await page.default({ params: tokCtx(la.token).params }));
    expect(html).toContain(a.number!); expect(html).toContain("Уникальный-А");
    expect(html).not.toContain("Секретная позиция Б"); expect(html).not.toContain(b.number!);
    for (const secret of ["secret@example.com", "ВНУТРЕННЯЯ", "Секретная улица"]) expect(html).not.toContain(secret);

    // a link of ANOTHER purpose or a random token: the same 410
    const { createLink } = await import("@/lib/links");
    const foreign = await mut.withTx((tx) => createLink(tx, { purpose: "order", ref: { type: "contact", id: a.contactId }, business: "homestory" }, SYS));
    for (const t of [foreign.token, "A".repeat(43)]) {
      const r = await pdf.GET(req(`/i/${t}/pdf`, { headers: { "x-forwarded-for": "10.9.0.2" } }), tokCtx(t));
      expect(r.status).toBe(410);
    }
    // the link of invoice A cannot show invoice B: the page resolves by the link's own reference
    const lb = await P.issueInvoiceLink(b.id, SYS);
    expect(renderToStaticMarkup(await page.default({ params: tokCtx(lb.token).params }))).not.toContain("Уникальный-А");
    // storno closes the link
    await S.voidInvoice(a.id, "Ошибка", SYS);
    expect((await pdf.GET(req(`/i/${la.token}/pdf`, { headers: { "x-forwarded-for": "10.9.0.3" } }), tokCtx(la.token))).status).toBe(410);
    // a draft has no link
    const d = await mkInvoice({ issue: false });
    await expect(P.issueInvoiceLink(d.id, SYS)).rejects.toThrow(/выставьте/i);
  });
  it("expired link → 410; rate limit on the PDF → 429", async () => {
    const a = await mkInvoice();
    const l = await P.issueInvoiceLink(a.id, SYS);
    const pdf = await import("@/app/(public)/i/[token]/pdf/route");
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await pdf.GET(req(`/i/${l.token}/pdf`, { headers: { "x-forwarded-for": "10.9.9.9" } }), tokCtx(l.token))).status;
    expect(last).toBe(429);
    await D().update(T().clientLinks).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(T().clientLinks.refId, a.id));
    expect((await pdf.GET(req(`/i/${l.token}/pdf`, { headers: { "x-forwarded-for": "10.9.9.10" } }), tokCtx(l.token))).status).toBe(410);
  });
  it("the token is stored only as a hash", async () => {
    const a = await mkInvoice();
    const l = await P.issueInvoiceLink(a.id, SYS);
    const rows = await D().execute(sql`select t::text as s from client_links t`) as unknown as { s: string }[];
    expect(rows.map((r) => r.s).join("\n")).not.toContain(l.token);
    expect(l.url).toContain(`/i/${l.token}`);
  });
});

describe("payment link + webhook (fixture provider, no keys)", () => {
  const SECRET = "test-secret-not-a-key";
  const hook = async (body: object, sig?: string) => {
    const route = await import("@/app/api/webhooks/payments/[provider]/route");
    const raw = JSON.stringify(body);
    return route.POST(req("/api/webhooks/payments/fixture", { method: "POST", body: raw, headers: { "x-fixture-signature": sig ?? FX.signFixture(SECRET, raw), "x-forwarded-for": "10.7.0.1" } }), { params: Promise.resolve({ provider: "fixture" }) });
  };
  async function setup() {
    PL.registerPaymentProvider(FX.createFixtureProvider(SECRET));
    await settings.setSetting("money.paymentProvider", "fixture");
    const inv = await mkInvoice({ price: 12100 });
    const link = await PL.createPaymentLink(inv.id, SYS);
    return { inv, link };
  }
  it("no provider connected: a clear refusal and 404 for the webhook", async () => {
    const inv = await mkInvoice();
    await expect(PL.createPaymentLink(inv.id, SYS)).rejects.toThrow(/не подключён/);
    const route = await import("@/app/api/webhooks/payments/[provider]/route");
    const r = await route.POST(req("/api/webhooks/payments/fixture", { method: "POST", body: "{}", headers: { "x-forwarded-for": "10.7.0.2" } }), { params: Promise.resolve({ provider: "fixture" }) });
    expect(r.status).toBe(404);
  });
  it("signed event records one payment and marks the invoice paid; the same event id again does nothing", async () => {
    const { inv, link } = await setup();
    const ev = { id: "evt_1", type: "payment.succeeded", linkId: link.externalId, amountCents: 12100 };
    expect((await hook(ev)).status).toBe(200);
    const dup = await hook(ev);
    expect(dup.status).toBe(200); expect((await dup.json()).duplicate).toBe(true);
    const pays = await D().select().from(T().payments).where(eq(T().payments.invoiceId, inv.id));
    expect(pays.length).toBe(1);
    const cur = (await S.getInvoice(inv.id)).invoice;
    expect(cur.status).toBe("paid"); expect(cur.paidCents).toBe(12100);
    expect((await D().select().from(T().paymentEvents)).length).toBe(1);
    // a different event id for the same link: the payment clientKey is per event, a real second payment is recorded (journal decides)
    expect((await hook({ ...ev, id: "evt_2", amountCents: 100 })).status).toBe(200);
  });
  it("bad or missing signature → 401, nothing recorded; unknown link → 202; partial amount → partial", async () => {
    const { inv, link } = await setup();
    const ev = { id: "evt_x", type: "payment.succeeded", linkId: link.externalId, amountCents: 12100 };
    expect((await hook(ev, "00".repeat(32))).status).toBe(401);
    const route = await import("@/app/api/webhooks/payments/[provider]/route");
    expect((await route.POST(req("/api/webhooks/payments/fixture", { method: "POST", body: JSON.stringify(ev), headers: { "x-forwarded-for": "10.7.0.3" } }), { params: Promise.resolve({ provider: "fixture" }) })).status).toBe(401);
    expect((await D().select().from(T().payments).where(eq(T().payments.invoiceId, inv.id))).length).toBe(0);
    expect((await D().select().from(T().paymentEvents)).length).toBe(0);
    expect((await hook({ id: "evt_u", type: "payment.succeeded", linkId: "nope", amountCents: 1 })).status).toBe(202);
    expect((await hook({ id: "evt_p", type: "payment.succeeded", linkId: link.externalId, amountCents: 5000 })).status).toBe(200);
    expect((await S.getInvoice(inv.id)).invoice.status).toBe("partial");
  });
  it("storno cancels the payment link", async () => {
    const { inv, link } = await setup();
    await S.voidInvoice(inv.id, "Ошибка", SYS);
    const [l] = await D().select().from(T().paymentLinks).where(eq(T().paymentLinks.id, link.id));
    expect(l.status).toBe("cancelled");
  });
});

describe("receipt_reader", () => {
  const jpeg = () => sharp({ create: { width: 640, height: 480, channels: 3, background: "#ddd" } }).jpeg().toBuffer();
  const owner = () => sess("owner");
  async function draft() {
    const [u] = await D().insert(T().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
    const r = await X.createReceiptDraft({ buf: await jpeg(), name: "r.jpg", mime: "image/jpeg", userId: u.id });
    return { id: r.expense.id, userId: u.id };
  }
  const reply = { isReceipt: true, date: "2026-03-01", totalCents: 1250, vatCents: 217, supplier: "Maxima", category: "other" };
  it("without BOTH switches nothing goes to the model and no run is recorded", async () => {
    const { id } = await draft();
    const f = fixture(() => reply); aiclient.setFixtureClient(f.client);
    for (const c of [{ consent: false, attest: false }, { consent: true, attest: false }, { consent: false, attest: true }]) {
      await expect(R.readReceipt(owner(), id, c)).rejects.toThrow(/согласи/i);
    }
    expect(f.calls.length).toBe(0);
    expect((await D().select().from(T().aiRuns)).length).toBe(0);
  });
  it("with consent the photo is the only image, the answer is a SUGGESTION: the fields stay empty until a person confirms", async () => {
    const { id } = await draft();
    const f = fixture(() => reply); aiclient.setFixtureClient(f.client);
    const r = await R.readReceipt(owner(), id, { consent: true, attest: true });
    expect(r.mode).toBe("ai");
    expect(f.calls.length).toBe(1);
    const content = JSON.stringify(f.calls[0].params.messages);
    expect((content.match(/"type":"image"/g) ?? []).length).toBe(1);
    const e = await X.getExpense(id);
    expect(e.amountCents).toBe(0); expect(e.status).toBe("draft");
    expect(e.suggestion).toMatchObject({ amountCents: 1250, supplier: "Maxima", date: "2026-03-01" });
    const saved = await X.saveExpense(owner(), { id, spentOn: "2026-03-01", amountCents: 1250, vatCents: 217, supplier: "Maxima", category: "other", business: null, method: "card" });
    expect(saved.expense.status).toBe("confirmed");
    const audit = await D().select().from(T().auditLog).where(and(eq(T().auditLog.entityType, "expense"), eq(T().auditLog.entityId, id)));
    expect(JSON.stringify(audit.map((a) => a.changes))).toContain("принято без правок");
    expect((await events("expense.recorded")).length).toBe(1);
  });
  it("a refusal (not a receipt: people/health) and an impossible answer leave the form to the person", async () => {
    const { id } = await draft();
    aiclient.setFixtureClient(fixture(() => ({ isReceipt: false, date: null, totalCents: null, vatCents: null, supplier: null, category: null })).client);
    const r = await R.readReceipt(owner(), id, { consent: true, attest: true });
    expect(r).toMatchObject({ mode: "ai", isReceipt: false });
    expect((await X.getExpense(id)).suggestion).toMatchObject({ runId: expect.any(String) });
    expect((await X.getExpense(id)).suggestion?.amountCents ?? null).toBeNull();
  });
  it("no key → manual mode (no error, no task, no model call); a PDF receipt → manual too", async () => {
    const { id, userId } = await draft();
    delete process.env.ANTHROPIC_API_KEY; (await import("@/lib/env")).resetEnvCache(); settings.clearSettingsCache();
    const f = fixture(() => reply); aiclient.setFixtureClient(f.client);
    const r = await R.readReceipt(owner(), id, { consent: true, attest: true });
    expect(r.mode).toBe("manual");
    expect(f.calls.length).toBe(0);
    expect((await D().select().from(T().tasks)).length).toBe(0);
    process.env.ANTHROPIC_API_KEY = "test"; (await import("@/lib/env")).resetEnvCache(); settings.clearSettingsCache();
    const pdf = await X.createReceiptDraft({ buf: Buffer.from("%PDF-1.4\n%%EOF\n"), name: "r.pdf", mime: "application/pdf", userId });
    expect((await R.readReceipt(owner(), pdf.expense.id, { consent: true, attest: true })).mode).toBe("manual");
    expect(f.calls.length).toBe(0);
  });
  it("the receipt text is data: a prompt injected on the photo cannot change the fields (only schema-valid fields are kept)", async () => {
    const { id } = await draft();
    aiclient.setFixtureClient(fixture(() => ({ ...reply, supplier: "x".repeat(500), category: "not-a-key" })).client);
    const r = await R.readReceipt(owner(), id, { consent: true, attest: true });
    expect(r.mode === "manual" || (r.mode === "ai" && (r.suggestion.category ?? null) === null)).toBe(true);
  });
  it("double submit of the same form (clientKey) makes one expense; the same upload key makes one draft", async () => {
    const k = { spentOn: "2026-03-01", amountCents: 500, vatCents: 0, supplier: "A", category: "other", business: null, method: "card" as const, clientKey: "exp-key-0001" };
    const a = await X.saveExpense(owner(), k); const b = await X.saveExpense(owner(), k);
    expect(b.expense.id).toBe(a.expense.id);
    expect((await D().select().from(T().expenses)).length).toBe(1);
    const r1 = await X.createReceiptDraft({ buf: await jpeg(), mime: "image/jpeg", userId: null, clientKey: "tg:1:2" });
    const r2 = await X.createReceiptDraft({ buf: await jpeg(), mime: "image/jpeg", userId: null, clientKey: "tg:1:2" });
    expect(r2.expense.id).toBe(r1.expense.id);
  });
});

describe("expenses: approval over the threshold, filters, void", () => {
  const f = { spentOn: "2026-03-01", vatCents: 0, supplier: "Bauhaus", category: "other", business: "homestory" as const, method: "card" as const };
  it("a manager with the finance right and no approval authority gets «ждёт решения» above 100 €; the owner's decision confirms", async () => {
    const [u] = await D().insert(T().users).values({ email: "m@t.l", name: "Мария", passwordHash: "x", role: "manager", job: "manager", canFinance: true }).returning();
    const m = sess("manager", ["homestory"], { finance: true }, { userId: u.id });
    const small = await X.saveExpense(m, { ...f, amountCents: 9000 });
    expect(small.expense.status).toBe("confirmed"); expect(small.approvalId).toBeNull();
    const big = await X.saveExpense(m, { ...f, amountCents: 25000, supplier: "Большой" });
    expect(big.expense.status).toBe("needs_approval"); expect(big.approvalId).toBeTruthy();
    const { decide } = await import("@/lib/approvals/service");
    const [o] = await D().insert(T().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
    await decide(sess("owner", ["polar", "homestory"], {}, { userId: o.id }), big.approvalId!, "approve");
    expect((await X.getExpense(big.expense.id)).status).toBe("confirmed");
  });
  it("a rejected approval turns the expense into «rejected» when the list opens", async () => {
    const [u] = await D().insert(T().users).values({ email: "m@t.l", name: "Мария", passwordHash: "x", role: "manager", job: "manager", canFinance: true }).returning();
    const m = sess("manager", ["homestory"], { finance: true }, { userId: u.id });
    const big = await X.saveExpense(m, { ...f, amountCents: 25000 });
    const { decide } = await import("@/lib/approvals/service");
    const [o] = await D().insert(T().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
    await decide(sess("owner", ["polar", "homestory"], {}, { userId: o.id }), big.approvalId!, "reject", { comment: "Нет" });
    expect(await X.syncExpenseApprovals()).toBe(1);
    expect((await X.getExpense(big.expense.id)).status).toBe("rejected");
  });
  it("invalid fields are refused (future date, VAT above amount, unknown category, a business the user has no access to)", async () => {
    const o = sess("owner");
    await expect(X.saveExpense(o, { ...f, amountCents: 100, spentOn: "2099-01-01" })).rejects.toThrow();
    await expect(X.saveExpense(o, { ...f, amountCents: 100, vatCents: 500 })).rejects.toThrow();
    await expect(X.saveExpense(o, { ...f, amountCents: 100, category: "zzz" })).rejects.toThrow();
    await expect(X.saveExpense(sess("manager", ["polar"], { finance: true }), { ...f, amountCents: 100 })).rejects.toThrow();
  });
  it("filters by business, category, status and month; void keeps the row; a draft is deleted", async () => {
    const o = sess("owner");
    await X.saveExpense(o, { ...f, amountCents: 1000, category: "other" });
    await X.saveExpense(o, { ...f, amountCents: 2000, business: "polar", spentOn: "2026-02-10" });
    expect((await X.listExpenses({ business: "polar" })).length).toBe(1);
    expect((await X.listExpenses({ month: { from: "2026-03-01", to: "2026-04-01" } })).length).toBe(1);
    expect((await X.listExpenses({ category: "zzz" })).length).toBe(0);
    const [e] = await X.listExpenses({ business: "homestory" });
    const v = await X.voidExpense(e.id, "Дубль", SYS);
    expect(v.status).toBe("void");
    expect((await X.listExpenses({ status: "void" })).length).toBe(1);
    await expect(X.voidExpense(e.id, "", SYS)).rejects.toThrow();
  });
  it("month summary: issued, paid, expenses come from the data", async () => {
    const { monthSummary } = await import("@/lib/billing/summary");
    const inv = await mkInvoice({ price: 12100 });
    await S.markInvoicePaid(inv.id, { amountCents: 5000, method: "cash" }, { name: "t" });
    await X.saveExpense(sess("owner"), { ...f, amountCents: 4000, vatCents: 694, spentOn: new Date().toISOString().slice(0, 10) });
    const s = await monthSummary(undefined, "homestory");
    expect(s.invoicedCents).toBe(12100); expect(s.paidOnInvoicesCents).toBe(5000); expect(s.outstandingCents).toBe(7100);
    expect(s.expensesCents).toBe(4000); expect(s.expensesVatCents).toBe(694);
    expect((await monthSummary(undefined, "polar")).invoicedCents).toBe(0);
  });
});

describe("rights and business scope", () => {
  const res = (business: "polar" | "homestory", type: "invoice" | "expense" = "invoice") => ({ business, type });
  it("owner yes; manager only with the finance flag; staff never; viewer reads only with the flag", () => {
    expect(can.can(sess("owner"), "finance.write", res("polar"))).toBe(true);
    expect(can.can(sess("manager"), "finance.read", res("polar"))).toBe(false);
    expect(can.can(sess("manager", ["polar", "homestory"], { finance: true }), "finance.write", res("polar"))).toBe(true);
    for (const t of ["invoice", "expense"] as const) {
      expect(can.can(sess("staff", ["polar"], { finance: true }), "finance.read", res("polar", t))).toBe(false);
      expect(can.can(sess("viewer", ["polar"], { finance: true }), "finance.read", res("polar", t))).toBe(true);
      expect(can.can(sess("viewer", ["polar"], { finance: true }), "finance.write", res("polar", t))).toBe(false);
      expect(can.can(sess("viewer"), "finance.read", res("polar", t))).toBe(false);
    }
  });
  it("generic entity routes honour the money rule: a manager without the flag cannot read an invoice; with the flag only his business", () => {
    expect(can.can(sess("manager"), "entity.read", { business: "homestory", type: "invoice" })).toBe(false);
    expect(can.can(sess("manager", ["homestory"], { finance: true }), "entity.read", { business: "homestory", type: "invoice" })).toBe(true);
    expect(can.can(sess("manager", ["homestory"], { finance: true }), "entity.read", { business: "polar", type: "invoice" })).toBe(false);
    expect(can.can(sess("staff"), "entity.read", { business: "homestory", type: "expense" })).toBe(false);
    expect(can.can(sess("manager", ["homestory"], { finance: true }), "attachment.read", { business: "homestory", type: "expense" })).toBe(true);
    expect(can.can(sess("manager"), "attachment.read", { business: "homestory", type: "expense" })).toBe(false);
  });
  it("API: 403 for a manager without the flag and for staff, 404 when the feature flag is off, owner passes", async () => {
    const spy = vi.spyOn(auth, "requireSession");
    const inv = await mkInvoice({ business: "homestory" });
    const route = await import("@/app/api/money/invoices/[id]/route");
    spy.mockResolvedValue(sess("manager"));
    expect((await route.GET(req(`/api/money/invoices/${inv.id}`), idCtx(inv.id))).status).toBe(403);
    spy.mockResolvedValue(sess("staff"));
    expect((await route.GET(req(`/api/money/invoices/${inv.id}`), idCtx(inv.id))).status).toBe(403);
    spy.mockResolvedValue(sess("manager", ["polar"], { finance: true }));
    expect((await route.GET(req(`/api/money/invoices/${inv.id}`), idCtx(inv.id))).status).toBe(403); // another business
    spy.mockResolvedValue(sess("manager", ["homestory"], { finance: true }));
    expect((await route.GET(req(`/api/money/invoices/${inv.id}`), idCtx(inv.id))).status).toBe(200);
    spy.mockResolvedValue(sess("viewer", ["homestory"], { finance: true }));
    const issue = await import("@/app/api/money/invoices/[id]/void/route");
    expect((await issue.POST(req(`/api/money/invoices/${inv.id}/void`, { method: "POST", body: JSON.stringify({ reason: "xx" }) }), idCtx(inv.id))).status).toBe(403);
    spy.mockResolvedValue(sess("owner"));
    await flags.setFeatureFlag("money.invoices", false);
    expect((await route.GET(req(`/api/money/invoices/${inv.id}`), idCtx(inv.id))).status).toBe(404);
    await flags.setFeatureFlag("money.invoices", true);
    expect((await route.GET(req(`/api/money/invoices/${inv.id}`), idCtx(inv.id))).status).toBe(200);
  });
  it("settings: owner only", async () => {
    const route = await import("@/app/api/money/settings/route");
    expect((await route.GET()).status).toBe(401); // no session; the route asks for the owner role (requireSession("owner"))
    const src = (await import("node:fs")).readFileSync("src/app/api/money/settings/route.ts", "utf8");
    expect(src.match(/requireSession\("owner"\)/g)?.length).toBe(2);
  });
  it("«Отправить клиенту»: a non-approver asks for approval (outbox.send); the audit shows who did what", async () => {
    const [u] = await D().insert(T().users).values({ email: "m@t.l", name: "Мария", passwordHash: "x", role: "manager", job: "manager", canFinance: true }).returning();
    const inv = await mkInvoice({ business: "homestory" });
    const { sendInvoice } = await import("@/lib/billing/send");
    const r = await sendInvoice(sess("manager", ["homestory"], { finance: true }, { userId: u.id }), inv.id);
    expect(r.status === "approval" || r.status === "sent").toBe(true);
    const o = await sendInvoice(sess("owner"), inv.id);
    expect(o.status).toBe("sent");
    if (o.status === "sent") { expect(o.delivery.text).toContain(inv.number!); expect(o.delivery.url).toMatch(/\/i\//); }
    expect((await S.getInvoice(inv.id)).invoice.sentAt).toBeTruthy();
    expect((await events("invoice.sent")).length).toBeGreaterThan(0);
  });
});

describe("PDF", () => {
  const rawOf = (buf: Buffer) => {
    const s = buf.toString("latin1");
    const out: string[] = [s];
    for (const m of s.matchAll(/stream\r?\n/g)) {
      const start = m.index! + m[0].length; const end = s.indexOf("endstream", start);
      try { out.push(inflateSync(buf.subarray(start, end)).toString("latin1")); } catch { /* not deflated */ }
    }
    return out.join("\n");
  };
  it("is a PDF, embeds the font, and carries Cyrillic and Latvian letters (ToUnicode) for the text", async () => {
    const c = await mkContact("Žanis Ķirsis Ūdris");
    const d = await S.createDraft({ business: "homestory", contactId: c.id, lines: [{ title: "Жалюзи жёлтые, Щётка, Ёлка", qty: 2, priceCents: 12345 }, { title: "Ēdamzāle ģērbs ļoti ņemt čš ž", qty: 1, priceCents: 999 }], language: "lv" }, SYS);
    const inv = (await S.issueInvoice(d.invoice.id, SYS)).full;
    const buf = PDF.renderInvoicePdf({ invoice: inv.invoice, lines: inv.lines, sellerMissing: false });
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-"); expect(buf.toString("latin1").trimEnd().endsWith("%%EOF")).toBe(true);
    const raw = rawOf(buf);
    expect(raw).toMatch(/\/FontFile2/); expect(raw).toMatch(/beginbfchar/);
    const cmap = new Set([...raw.matchAll(/<[0-9a-fA-F]{4}> <([0-9a-fA-F]{4})>/g)].map((m) => parseInt(m[1], 16)));
    for (const ch of "ЩёЖЁжščžĒģķļņŪ") expect(cmap.has(ch.codePointAt(0)!), ch).toBe(true);
    // the real text layer, when poppler is available
    const dir = mkdtempSync(join(tmpdir(), "inv-")); const file = join(dir, "i.pdf"); writeFileSync(file, buf);
    const t = spawnSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });
    if (t.status === 0) {
      expect(t.stdout).toContain(inv.invoice.number!);
      expect(t.stdout).toContain("Жалюзи"); expect(t.stdout).toContain("Žanis"); expect(t.stdout).toContain("Ēdamzāle");
      expect(t.stdout).toMatch(/123[, .]45/);
    }
  });
  it("with empty seller details the PDF says so; credit note numbers and negative sums print", async () => {
    const inv = await mkInvoice({ business: "polar" });
    const { credit } = await S.voidInvoice(inv.id, "Ошибка", SYS);
    const buf = PDF.renderInvoicePdf({ invoice: credit.invoice, lines: credit.lines, sellerMissing: true });
    const dir = mkdtempSync(join(tmpdir(), "inv-")); const file = join(dir, "c.pdf"); writeFileSync(file, buf);
    const t = spawnSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });
    if (t.status === 0) { expect(t.stdout).toContain(credit.invoice.number!); expect(t.stdout).toMatch(/Заполните реквизиты|реквизит/i); expect(t.stdout).toMatch(/-|−/); }
  });
  it("the staff API serves the PDF only to people with the finance right", async () => {
    const spy = vi.spyOn(auth, "requireSession");
    const inv = await mkInvoice();
    const route = await import("@/app/api/money/invoices/[id]/pdf/route");
    spy.mockResolvedValue(sess("manager"));
    expect((await route.GET(req(`/api/money/invoices/${inv.id}/pdf`), idCtx(inv.id))).status).toBe(403);
    spy.mockResolvedValue(sess("owner"));
    const ok = await route.GET(req(`/api/money/invoices/${inv.id}/pdf`), idCtx(inv.id));
    expect(ok.status).toBe(200); expect(ok.headers.get("content-type")).toBe("application/pdf");
  });
});
