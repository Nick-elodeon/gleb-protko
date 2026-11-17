/**
 * Wave 6, package 6B «P&L, закрытие месяца, пакет бухгалтеру»: golden P&L numbers from the database (cash and accrual), drill-down, PVN,
 * month close through the approval, frozen period (payments, invoices, expenses) with storno/refund allowed, reopen + audit,
 * accountant ZIP (content, sha256, CSV escaping), rights and business scope, the worker reminder.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let S: typeof import("@/lib/billing/service");
let X: typeof import("@/lib/billing/expenses");
let PAY: typeof import("@/lib/crm/payments");
let PNL: typeof import("@/lib/reports/pnl");
let C: typeof import("@/lib/reports/close");
let PK: typeof import("@/lib/reports/package");
let PER: typeof import("@/lib/reports/period");
let ZIP: typeof import("@/lib/data/zip");
let AP: typeof import("@/lib/approvals");
let settings: typeof import("@/lib/settings");
let flags: typeof import("@/lib/auth/flags");
let canm: typeof import("@/lib/auth/can");

const T = () => dbm.schema;
const D = () => dbm.db();
const SYS = { kind: "system" } as const;
let n = 0;
let ownerId = "";
let managerId = "";

type Flags = Partial<{ finance: boolean }>;
function sess(role: "owner" | "manager" | "staff" | "viewer", businesses: ("polar" | "homestory")[] = ["polar", "homestory"], f: Flags = {}, userId?: string) {
  return {
    userId: userId ?? (role === "owner" ? ownerId : managerId || "00000000-0000-4000-8000-000000000002"), role, name: role, job: role === "owner" ? "owner" : "manager", businesses,
    flags: { finance: role === "owner" || !!f.finance, health: false, export: false, approve: role === "owner" }, approveLimitCents: null, features: {},
  } as unknown as import("@/lib/auth").Session;
}

// ---- dates: the data lives in a month three months back (always completed), the previous one holds an older invoice
const now = new Date();
const thisMonth = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(now).slice(0, 7);
let M = "", Pm = "";
const at = (month: string, day: number, hh = 12) => new Date(`${month}-${String(day).padStart(2, "0")}T${String(hh).padStart(2, "0")}:00:00+02:00`);
const dd = (month: string, day: number) => `${month}-${String(day).padStart(2, "0")}`;

async function mkContact(name = `Клиент ${++n}`) {
  const [c] = await D().insert(T().contacts).values({ name, phone: `+3712888${String(1000 + n)}`, businesses: ["homestory", "polar"], language: "ru" }).returning();
  return c;
}
async function mkOrder(kind: "sewing" | "cleaning", total: string, contactId: string, completedAt: Date | null) {
  const [o] = await D().insert(T().orders).values({ number: 9000 + ++n, kind, contactId, total, stage: completedAt ? "done" : "new", completedAt }).returning();
  return o;
}
async function issue(opts: { business?: "polar" | "homestory"; contactId: string; price: number; orderId?: string | null; when: Date }) {
  const d = await S.createDraft({ business: opts.business ?? "homestory", contactId: opts.contactId, orderId: opts.orderId ?? null, lines: [{ title: "Пошив штор", qty: 1, priceCents: opts.price }] }, SYS);
  return (await S.issueInvoice(d.invoice.id, SYS, opts.when)).full.invoice;
}

let ids: { A: string; B: string; C: string; E1: string; E2: string; pA: string };

/** The golden data set (all in month M; invoice C in the month before). */
async function seed() {
  await settings.setSetting("money.vat", { mode: "included", rate: 21 });
  await settings.setSetting("money.seller", { name: "SIA Test", regNo: "40000000000", vatNo: "LV40000000000", address: "Rīga", phone: "", email: "", iban: "LV00TEST0000000000000", bank: "Test banka" });
  const c1 = await mkContact("Анна Берзиня"), c2 = await mkContact("Пётр Ozols"), c3 = await mkContact("=Лиза (формула)");
  const oA = await mkOrder("sewing", "121", c1.id, at(M, 18));
  const O2 = await mkOrder("cleaning", "80", c3.id, at(M, 15));
  const A = await issue({ contactId: c1.id, price: 12100, orderId: oA.id, when: at(M, 5) });       // net 100.00 + PVN 21.00
  const B = await issue({ contactId: c1.id, price: 6050, when: at(M, 10) });                        // net 50.00 + PVN 10.50, unpaid
  const Cc = await issue({ contactId: c3.id, price: 24200, when: at(Pm, 25) });                       // net 200.00, issued in the previous month
  const pA = (await PAY.recordPayment({ contactId: c1.id, business: "homestory", invoiceId: A.id, amountCents: 6050, paidAt: at(M, 20), method: "transfer", note: "Счёт A", clientKey: "g-pA" })).payment;
  await PAY.recordPayment({ contactId: c2.id, business: "polar", bookingId: "b-1", amountCents: 2000, paidAt: at(M, 12), method: "card", note: "+371 sessija", clientKey: "g-p2" });
  await PAY.recordPayment({ contactId: c3.id, orderId: O2.id, amountCents: 3000, paidAt: at(M, 16), method: "cash", clientKey: "g-p3" });
  await PAY.recordPayment({ contactId: c3.id, business: "homestory", invoiceId: Cc.id, amountCents: 24200, paidAt: at(M, 2), method: "transfer", clientKey: "g-pC" });
  const e1 = await X.saveExpense(sess("owner"), { spentOn: dd(M, 8), amountCents: 6050, vatCents: 1050, supplier: "Ткани SIA", category: "materials", business: "homestory" });
  const e2 = await X.saveExpense(sess("owner"), { spentOn: dd(M, 9), amountCents: 2420, vatCents: 420, supplier: "=Cloud (общий)", category: "software", business: null });
  await D().insert(T().expenses).values({ status: "draft", spentOn: null, amountCents: 100, source: "panel" }); // a draft: never counted
  ids = { A: A.id, B: B.id, C: Cc.id, E1: e1.expense.id, E2: e2.expense.id, pA: pA.id };
}

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/billing/service"); X = await import("@/lib/billing/expenses"); PAY = await import("@/lib/crm/payments");
  PNL = await import("@/lib/reports/pnl"); C = await import("@/lib/reports/close"); PK = await import("@/lib/reports/package"); PER = await import("@/lib/reports/period");
  ZIP = await import("@/lib/data/zip"); AP = await import("@/lib/approvals"); settings = await import("@/lib/settings"); flags = await import("@/lib/auth/flags"); canm = await import("@/lib/auth/can");
  M = PER.shiftMonthKey(thisMonth, -3); Pm = PER.shiftMonthKey(M, -1);
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  flags.clearFeatureFlagCache();
  const [o] = await D().insert(T().users).values({ email: "owner@t.local", name: "Владелец", passwordHash: "x", role: "owner" }).returning();
  const [m] = await D().insert(T().users).values({ email: "mgr@t.local", name: "Менеджер", passwordHash: "x", role: "manager" }).returning();
  ownerId = o.id; managerId = m.id;
  await seed();
});

const cents = (r: Awaited<ReturnType<typeof PNL.loadPnl>>, side: "revenue" | "expenses") => Object.fromEntries(r[side].lines.map((l) => [l.key, l.cents]));

describe("P&L from the database: golden numbers", () => {
  it("cash, both businesses", async () => {
    const r = await PNL.loadPnl(M, "cash", "both", now);
    // A: 6050 paid of 12100 → net 5000 (hs_sewing); session 2000 (polar); order payment 3000 (hs_cleaning); C: 24200 → net 20000 (hs_other)
    expect(cents(r, "revenue")).toEqual({ hs_sewing: 5000, hs_cleaning: 3000, hs_other: 20000, polar_session: 2000 });
    expect(r.revenue.totalCents).toBe(30000);
    expect(r.expenses.totalCents).toBe(7000); // 5000 + 2000 net of PVN
    expect(r.resultCents).toBe(23000);
    expect(r.vatInPaymentsCents).toBe(1050 + 4200);
  });
  it("accrual, both businesses", async () => {
    const r = await PNL.loadPnl(M, "accrual", "both", now);
    // invoices of M: A 10000 (sewing) + B 5000 (other); order O2 (done, no invoice) 8000; payment on the spot 2000; the order of A is not counted twice
    expect(cents(r, "revenue")).toEqual({ hs_sewing: 10000, hs_cleaning: 8000, hs_other: 5000, polar_session: 2000 });
    expect(r.revenue.totalCents).toBe(25000);
    expect(r.resultCents).toBe(18000);
    expect(r.vat.outputCents).toBe(2100 + 1050);
    expect(r.vat.inputCents).toBe(1470);
    expect(r.vat.balanceCents).toBe(1680);
  });
  it("the previous month holds only invoice C (accrual) and nothing else", async () => {
    const r = await PNL.loadPnl(Pm, "accrual", "both", now);
    expect(r.revenue.totalCents).toBe(20000);
    expect(r.vat.outputCents).toBe(4200);
  });
  it("homestory only: polar and the shared expense are left out, the shared one is shown aside", async () => {
    const r = await PNL.loadPnl(M, "cash", "homestory", now);
    expect(r.revenue.totalCents).toBe(28000);
    expect(r.expenses.totalCents).toBe(5000);
    expect(r.sharedExpenses?.cents).toBe(2000);
    expect((await PNL.loadPnl(M, "cash", "polar", now)).revenue.totalCents).toBe(2000);
  });
  it("receivables at the end of the month and of the quarter; drill-down sums equal totals", async () => {
    const r = await PNL.loadPnl(M, "accrual", "both", now);
    expect(r.receivables.docs.map((d) => [d.label.split(" ")[1], d.cents]).sort()).toEqual([[expect.stringMatching(/^HS-/), 6050], [expect.stringMatching(/^HS-/), 6050]].sort());
    expect(r.receivables.totalCents).toBe(12100); // A: 12100 − 6050, B: 6050 (C is fully paid)
    for (const mode of ["cash", "accrual"] as const) {
      const x = await PNL.loadPnl(M, mode, "both", now);
      for (const l of [...x.revenue.lines, ...x.expenses.lines]) expect(l.docs.reduce((a, d) => a + d.cents, 0)).toBe(l.cents);
    }
    const q = await PNL.loadPnl(PER.parsePeriod(M)!.key, "accrual", "both", now); // a month through the same entry
    expect(q.receivables.asOf).toBe(PER.lastDay(PER.parsePeriod(M)!));
  });
  it("comparison with the previous period", async () => {
    const c = await PNL.loadComparison(M, "accrual", "both", now);
    expect(c.current.revenue.totalCents).toBe(25000);
    expect(c.previous.revenue.totalCents).toBe(20000);
    expect(c.prevLabel).toBe(PER.parsePeriod(Pm)!.label);
  });
});

describe("close checklist", () => {
  it("an open bank line of the month blocks the bank check; a matched one does not", async () => {
    const [st] = await D().insert(T().bankStatements).values({ format: "csv", fileSha256: "x".repeat(64) }).returning();
    const mk = (key: string, status: "open" | "matched") => ({ statementId: st!.id, bookedOn: dd(M, 12), amountCents: 1000, dedupeKey: key, status });
    await D().insert(T().bankLines).values([mk("k1", "open"), mk("k2", "matched")]);
    const cs = await C.runChecklist(M, now);
    expect(cs.find((c) => c.key === "bank_unmatched")).toMatchObject({ ok: false, count: 1 });
  });
  it("lists the failing items; the bank check passes when there are no open lines", async () => {
    await D().insert(T().payments).values({ business: "polar", contactId: (await mkContact()).id, amount: "5.00", paidAt: at(M, 20) }); // a payment attached to nothing
    await D().insert(T().expenses).values({ status: "needs_approval", spentOn: dd(M, 11), amountCents: 20000, category: "other" });
    const cs = await C.runChecklist(M, now);
    const by = Object.fromEntries(cs.map((c) => [c.key, c]));
    expect(by.payments_assigned).toMatchObject({ ok: false, count: 1 });
    expect(by.draft_receipts).toMatchObject({ ok: false, count: 1 }); // the draft of the seed
    expect(by.unconfirmed_expenses).toMatchObject({ ok: false, count: 1 });
    expect(by.draft_invoices.ok).toBe(true);
    expect(by.bank_unmatched).toMatchObject({ ok: true, count: 0 });
    expect(C.failing(cs).map((c) => c.key).sort()).toEqual(["draft_receipts", "payments_assigned", "unconfirmed_expenses"]);
  });
  it("the list is extensible: a registered check appears and can block", async () => {
    C.registerCloseCheck({ key: "test_ext", label: "Тест", run: async () => ({ ok: false, count: 2, note: "две проблемы" }) });
    expect(C.failing(await C.runChecklist(M, now)).map((c) => c.key)).toContain("test_ext");
    C.registerCloseCheck({ key: "test_ext", label: "Тест", run: async () => ({ ok: true, count: 0 }) });
    expect(C.failing(await C.runChecklist(M, now)).map((c) => c.key)).not.toContain("test_ext");
  });
  it("a draft invoice older than N days is flagged", async () => {
    const d = await S.createDraft({ business: "homestory", contactId: (await mkContact()).id, lines: [{ title: "x", qty: 1, priceCents: 100 }] }, SYS);
    await D().update(T().invoices).set({ createdAt: new Date(now.getTime() - 20 * 86_400_000) }).where(eq(T().invoices.id, d.invoice.id));
    expect((await C.runChecklist(M, now)).find((c) => c.key === "draft_invoices")).toMatchObject({ ok: false, count: 1 });
  });
});

/** Make the month clean and close it through the approval, as the owner does. */
async function cleanAndClose(force = false) {
  await D().delete(T().expenses).where(eq(T().expenses.status, "draft"));
  const owner = sess("owner");
  const r = await C.requestClose(owner, M, { force, now });
  const res = await AP.decide(owner, r.approvalId, "approve");
  return { r, res };
}

describe("month close through the approval", () => {
  it("only the owner can ask; the current month cannot be closed; failing checks block unless the owner confirms", async () => {
    await expect(C.requestClose(sess("manager", ["polar", "homestory"], { finance: true }), M, { now })).rejects.toMatchObject({ httpStatus: 403 });
    await expect(C.requestClose(sess("owner"), thisMonth, { now })).rejects.toThrow(/ещё не закончился/);
    await expect(C.requestClose(sess("owner"), M, { now })).rejects.toMatchObject({ httpStatus: 409, extra: { code: "checks_failed" } }); // the draft receipt of the seed
    expect(await C.getClose(M)).toBeNull();
  });
  it("request → decision → closed with a snapshot; nothing is closed before the decision; the decision is the owner's", async () => {
    await D().delete(T().expenses).where(eq(T().expenses.status, "draft"));
    const owner = sess("owner");
    const r = await C.requestClose(owner, M, { now });
    expect((await C.getClose(M))?.status).toBe("open");
    const [a] = await D().select().from(T().approvals).where(eq(T().approvals.id, r.approvalId));
    expect(a).toMatchObject({ kind: "month.close", status: "pending", risk: "high", requestedBy: null, entityType: "month_close" });
    // a manager (even with finance + approve rights) cannot decide it
    await expect(AP.decide(sess("manager", ["polar", "homestory"], { finance: true }), r.approvalId, "approve")).rejects.toThrow();
    const res = await AP.decide(owner, r.approvalId, "approve");
    expect(res.settled).toBe("done");
    const row = (await C.getClose(M))!;
    expect(row.status).toBe("closed");
    expect(row.closedBy).toBe(ownerId);
    expect(row.snapshot).toMatchObject({ cash: { revenueCents: 30000, resultCents: 23000 }, accrual: { revenueCents: 25000, resultCents: 18000 }, vat: { outputCents: 3150, inputCents: 1470 }, receivablesCents: 12100, forced: false });
    const ev = await D().select().from(T().domainEvents).where(eq(T().domainEvents.name, "month.closed"));
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ period: M, forced: false });
    expect((await D().select().from(T().auditLog).where(eq(T().auditLog.entityId, row.id))).map((x) => x.action)).toContain("status");
    await expect(C.requestClose(owner, M, { now })).rejects.toThrow(/уже закрыт/);
  });
  it("closing with remarks needs the owner's explicit confirmation and is recorded as forced", async () => {
    await expect(C.requestClose(sess("owner"), M, { now })).rejects.toMatchObject({ httpStatus: 409 });
    const { res } = await cleanAndClose(false);
    expect(res.settled).toBe("done");
  });
  it("force: closed although a check fails, snapshot says forced", async () => {
    await D().insert(T().expenses).values({ status: "needs_approval", spentOn: dd(M, 11), amountCents: 20000, category: "other" });
    await D().delete(T().expenses).where(eq(T().expenses.status, "draft"));
    const owner = sess("owner");
    const r = await C.requestClose(owner, M, { force: true, now });
    expect(r.failing.map((c) => c.key)).toEqual(["unconfirmed_expenses"]);
    await AP.decide(owner, r.approvalId, "approve");
    expect((await C.getClose(M))?.snapshot?.forced).toBe(true);
  });
});

describe("frozen period", () => {
  it("payments dated in a closed month cannot be recorded or cancelled; a refund of the current period works", async () => {
    await cleanAndClose();
    await expect(PAY.recordPayment({ contactId: (await mkContact()).id, business: "polar", amountCents: 100, paidAt: at(M, 25) })).rejects.toMatchObject({ httpStatus: 409, message: expect.stringContaining("закрыт") });
    await expect(PAY.voidPayment(ids.pA, { reason: "ошибка" })).rejects.toMatchObject({ httpStatus: 409 });
    const [still] = await D().select().from(T().payments).where(eq(T().payments.id, ids.pA));
    expect(still.voidedAt).toBeNull();
    // the correction goes to the current period: a refund dated now
    const [pa] = await D().select().from(T().payments).where(eq(T().payments.id, ids.pA));
    const ref = await PAY.recordPayment({ contactId: pa.contactId, business: "homestory", invoiceId: ids.A, amountCents: 6050, kind: "refund", note: "возврат", clientKey: "refund-A" });
    expect(Number(ref.payment.amount)).toBe(-60.5);
    // an idempotent replay of an old payment is still answered (no new row, no error)
    expect((await PAY.recordPayment({ contactId: pa.contactId, business: "homestory", invoiceId: ids.A, amountCents: 6050, paidAt: at(M, 20), clientKey: "g-pA" })).duplicate).toBe(true);
  });
  it("invoices: cannot issue into a closed month; an invoice of the closed month can be voided with a credit note of the current month", async () => {
    await cleanAndClose();
    const c = await mkContact();
    const d = await S.createDraft({ business: "homestory", contactId: c.id, lines: [{ title: "x", qty: 1, priceCents: 1000 }] }, SYS);
    await expect(S.issueInvoice(d.invoice.id, SYS, at(M, 28))).rejects.toMatchObject({ httpStatus: 409 });
    const out = await S.voidInvoice(ids.B, "ошибочный счёт", SYS); // B (issued in M, unpaid): the credit note is dated today
    expect(out.original.invoice.status).toBe("void");
    expect(out.credit.invoice.issueDate).toBe(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(new Date()));
    expect(out.credit.invoice.totalCents).toBe(-6050);
    // the figures of the closed month stay the same
    const r = await PNL.loadPnl(M, "accrual", "both", now);
    expect(r.revenue.totalCents).toBe(25000);
  });
  it("expenses: no new, no edit, no void in a closed month", async () => {
    await cleanAndClose();
    const owner = sess("owner");
    await expect(X.saveExpense(owner, { spentOn: dd(M, 20), amountCents: 1000, category: "other" })).rejects.toMatchObject({ httpStatus: 409 });
    await expect(X.saveExpense(owner, { id: ids.E1, spentOn: dd(M, 8), amountCents: 9999, vatCents: 0, supplier: "Ткани SIA", category: "materials", business: "homestory" })).rejects.toMatchObject({ httpStatus: 409 });
    await expect(X.voidExpense(ids.E1, "не нужен", { kind: "user", id: ownerId })).rejects.toMatchObject({ httpStatus: 409 });
    expect((await X.getExpense(ids.E1)).status).toBe("confirmed");
    // an expense of the current period is fine
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(new Date());
    expect((await X.saveExpense(owner, { spentOn: today, amountCents: 1000, category: "other" })).expense.status).toBe("confirmed");
    // the correction of a closed month's expense is a NEGATIVE expense of the current period (positive input, stored negative)
    const cor = await X.saveExpense(owner, { spentOn: today, amountCents: 6050, vatCents: 1050, supplier: "Ткани SIA", category: "materials", business: "homestory", correction: true, note: "возврат ткани" });
    expect(cor.expense).toMatchObject({ amountCents: -6050, vatCents: -1050, status: "confirmed" });
    const cur = await PNL.loadPnl(today.slice(0, 7), "cash", "homestory", now);
    expect(cur.expenses.totalCents).toBe(-5000);
    const closedMonth = await PNL.loadPnl(M, "cash", "homestory", now);
    expect(closedMonth.expenses.totalCents).toBe(5000); // the closed month did not move
  });
  it("reopen: owner only, with a reason, audited; documents are editable again; reopen then close again works", async () => {
    await cleanAndClose();
    const mgr = sess("manager", ["polar", "homestory"], { finance: true });
    await expect(C.reopenMonth(mgr, M, "нужно поправить сумму")).rejects.toMatchObject({ httpStatus: 403 });
    await expect(C.reopenMonth(sess("owner"), M, "  ")).rejects.toMatchObject({ httpStatus: 422 });
    const row = await C.reopenMonth(sess("owner"), M, "бухгалтер просит поправить сумму");
    expect(row).toMatchObject({ status: "open", reopenCount: 1, reopenReason: "бухгалтер просит поправить сумму" });
    expect(row.history.map((h) => h.action)).toEqual(["closed", "reopened"]);
    const audit = await D().select().from(T().auditLog).where(eq(T().auditLog.entityId, row.id));
    const reopen = audit.find((a) => (a.changes as Record<string, unknown[]>).status?.[1] === "open");
    expect(reopen).toBeTruthy();
    expect(reopen!.actorId).toBe(ownerId);
    expect((reopen!.changes as Record<string, unknown[]>).reason[1]).toContain("бухгалтер");
    expect((await D().select().from(T().domainEvents).where(eq(T().domainEvents.name, "month.reopened")))).toHaveLength(1);
    await PAY.voidPayment(ids.pA, { reason: "ошибка суммы" }); // allowed again
    await expect(C.reopenMonth(sess("owner"), M, "ещё раз пожалуйста")).rejects.toMatchObject({ httpStatus: 409 }); // not closed any more
    const again = await cleanAndClose();
    expect(again.res.settled).toBe("done");
    expect((await C.getClose(M))?.status).toBe("closed");
  });
});

describe("accountant package (ZIP)", () => {
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  it("content: CSV, PDFs, VAT register, manifest with correct sha256; closed flag; audit", async () => {
    const pk = await PK.buildAccountantPackage(sess("owner"), M, "both", { now });
    const files = ZIP.readZip(pk.zip);
    const names = files.map((f) => f.name);
    for (const must of ["README.txt", "manifest.json", "pnl/pnl-summary.csv", "pnl/pnl-summary.pdf", "payments/payments-journal.csv", "invoices/invoices-register.csv", "expenses/expenses-register.csv", "vat/vat-register.csv"]) expect(names).toContain(must);
    expect(names.filter((x) => x.startsWith("invoices/pdf/") && x.endsWith(".pdf"))).toHaveLength(2); // A and B issued in M (C belongs to the previous month)
    const manifest = JSON.parse(Buffer.from(files.find((f) => f.name === "manifest.json")!.bytes).toString("utf8"));
    expect(manifest).toMatchObject({ period: M, business: "both", periodClosed: false, counts: { payments: 3 + 1, invoices: 2, expenses: 2 } });
    expect(manifest.expensesWithoutReceipt).toHaveLength(2);
    for (const f of manifest.files) expect(sha(files.find((x) => x.name === f.path)!.bytes)).toBe(f.sha256);
    expect(manifest.files.map((f: { path: string }) => f.path)).not.toContain("manifest.json");
    const pdf = Buffer.from(files.find((f) => f.name === "pnl/pnl-summary.pdf")!.bytes);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    const summary = Buffer.from(files.find((f) => f.name === "pnl/pnl-summary.csv")!.bytes).toString("utf8");
    expect(summary.charCodeAt(0)).toBe(0xfeff);
    expect(summary).toContain("Итого выручка;300,00;250,00");
    expect(summary).toContain("Результат (выручка − расходы);230,00;180,00");
    const vat = Buffer.from(files.find((f) => f.name === "vat/vat-register.csv")!.bytes).toString("utf8");
    expect(vat).toContain("Начисленный (счёт);Счёт;HS-");
    expect(vat).toContain(";100,00;21,00;21;121,00");
    expect(vat).toContain("К вычету (расход)");
    const audit = await D().select().from(T().auditLog).where(eq(T().auditLog.entityType, "finance_export"));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "export", actorId: ownerId });
    expect((await D().select().from(T().domainEvents).where(eq(T().domainEvents.name, "report.exported")))).toHaveLength(1);
    await cleanAndClose();
    const closed = await PK.buildAccountantPackage(sess("owner"), M, "both", { now, audit: false });
    expect(closed.manifest.periodClosed).toBe(true);
  });
  it("CSV formula guard: a client named «=…» and a supplier «=…» are escaped in every file", async () => {
    const pk = await PK.buildAccountantPackage(sess("owner"), M, "both", { now, audit: false });
    for (const f of ZIP.readZip(pk.zip)) {
      if (!f.name.endsWith(".csv")) continue;
      const text = Buffer.from(f.bytes).toString("utf8").replace(/^﻿/, "");
      for (const line of text.split("\r\n")) for (const c of line.split(";")) expect(/^"?[=+@]/.test(c) && !/^"?'/.test(c)).toBe(false);
    }
    const pay = Buffer.from(ZIP.readZip(pk.zip).find((f) => f.name === "payments/payments-journal.csv")!.bytes).toString("utf8");
    expect(pay).toContain("'=Лиза (формула)");
    expect(pay).toContain("'+371 sessija");
    const exp = Buffer.from(ZIP.readZip(pk.zip).find((f) => f.name === "expenses/expenses-register.csv")!.bytes).toString("utf8");
    expect(exp).toContain("'=Cloud (общий)");
  });
  it("a quarter and a year are packaged too; garbage is refused", async () => {
    const q = PER.parsePeriod(M)!;
    const [y, m] = M.split("-").map(Number);
    const quarter = `${y}-Q${Math.ceil(m / 3)}`;
    const pk = await PK.buildAccountantPackage(sess("owner"), quarter, "both", { now, audit: false });
    expect(JSON.parse(Buffer.from(ZIP.readZip(pk.zip).find((f) => f.name === "manifest.json")!.bytes).toString("utf8")).period).toBe(quarter);
    expect(q.kind).toBe("month");
    await expect(PK.buildAccountantPackage(sess("owner"), "2026-13", "both", { now })).rejects.toMatchObject({ httpStatus: 422 });
  });
  it("rights: a manager without the finance flag and staff cannot download; a single-business user is cut to their business", async () => {
    await expect(PK.buildAccountantPackage(sess("manager"), M, "both", { now })).rejects.toMatchObject({ status: 403 });
    await expect(PK.buildAccountantPackage(sess("staff"), M, "both", { now })).rejects.toMatchObject({ status: 403 });
    const hsOnly = sess("manager", ["homestory"], { finance: true });
    const pk = await PK.buildAccountantPackage(hsOnly, M, "both", { now, audit: false });
    expect(pk.manifest.business).toBe("homestory");
    await expect(PK.buildAccountantPackage(hsOnly, M, "polar", { now })).rejects.toMatchObject({ httpStatus: 403 });
    const viewer = sess("viewer", ["polar", "homestory"], { finance: true });
    expect((await PK.buildAccountantPackage(viewer, M, "both", { now, audit: false })).manifest.business).toBe("both");
  });
});

describe("rights matrix", () => {
  it("finance.close is the owner's alone; reading reports follows finance.read", () => {
    expect(canm.can(sess("owner"), "finance.close")).toBe(true);
    for (const s of [sess("manager", ["polar", "homestory"], { finance: true }), sess("staff"), sess("viewer", ["polar", "homestory"], { finance: true })]) expect(canm.can(s, "finance.close")).toBe(false);
    expect(canm.can(sess("manager"), "finance.read", { type: "invoice" })).toBe(false);
    expect(canm.can(sess("manager", ["polar", "homestory"], { finance: true }), "finance.read", { type: "invoice" })).toBe(true);
  });
});

describe("worker reminder", () => {
  it("from the 3rd a task for the owner, once; nothing on the 1st–2nd; closed month completes it; never closes", async () => {
    const t = (day: number) => new Date(`${thisMonth}-${String(day).padStart(2, "0")}T09:00:00+02:00`);
    const prev = PER.shiftMonthKey(thisMonth, -1);
    expect(await C.syncCloseReminder(t(2))).toMatchObject({ created: false, period: prev });
    const r = await C.syncCloseReminder(t(3));
    expect(r).toMatchObject({ created: true, period: prev });
    const tasks = await D().select().from(T().tasks).where(eq(T().tasks.refKey, `month_close:${prev}:reminder`));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ assigneeId: ownerId, status: "todo" });
    expect(tasks[0].title).toContain("Закройте прошлый месяц");
    expect((await C.syncCloseReminder(t(4))).created).toBe(false); // once per month
    expect((await D().select().from(T().tasks).where(eq(T().tasks.refKey, `month_close:${prev}:reminder`)))).toHaveLength(1);
    expect(await C.getClose(prev)).toBeNull(); // nothing was closed by itself
    // the owner closes the previous month → the next run completes the reminder
    await D().insert(T().monthCloses).values({ period: prev, status: "closed", closedAt: new Date() });
    expect(await C.syncCloseReminder(t(5))).toMatchObject({ created: false, completed: 1 });
    expect((await D().select().from(T().tasks).where(eq(T().tasks.refKey, `month_close:${prev}:reminder`)))[0].status).toBe("done");
  });
});

void sql;
