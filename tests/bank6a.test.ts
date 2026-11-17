/**
 * Wave 6A «Банковская выписка и сопоставление» (database): import and idempotency, matching (exact / partial / nothing),
 * «Подтвердить все точные» touches only the exact ones, double application, overpayment, orders, outgoing lines and expenses,
 * «не относится к бизнесу», deleting a statement, rights and business scope, API refusals (huge / broken file), discrepancies, privacy.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let B: typeof import("@/lib/bank/service");
let CSV: typeof import("@/lib/bank/csv");
let S: typeof import("@/lib/billing/service");
let settings: typeof import("@/lib/settings");
let flags: typeof import("@/lib/auth/flags");

const T = () => dbm.schema;
const D = () => dbm.db();
const SYS = { kind: "system" } as const;
const IBAN = "LV00TEST0000000000001";
let n = 0;

type Flags = Partial<{ finance: boolean; approve: boolean }>;
function sess(role: "owner" | "manager" | "staff" | "viewer", businesses: ("polar" | "homestory")[] = ["polar", "homestory"], f: Flags = {}, extra: Record<string, unknown> = {}) {
  return {
    userId: "00000000-0000-4000-8000-000000000001", role, name: role, job: role === "owner" ? "owner" : "manager", businesses,
    flags: { finance: role === "owner" || !!f.finance, health: false, export: false, approve: role === "owner" || !!f.approve },
    approveLimitCents: null, features: {}, ...extra,
  } as unknown as import("@/lib/auth").Session;
}
const OWNER = () => sess("owner");

async function mkContact(name = `Янис Тестов ${++n}`) {
  const [c] = await D().insert(T().contacts).values({ name, phone: `+3712888${String(1000 + n)}`, businesses: ["homestory", "polar"], language: "ru" }).returning();
  return c;
}
async function mkInvoice(opts: { business?: "polar" | "homestory"; price?: number; name?: string } = {}) {
  const c = await mkContact(opts.name);
  const d = await S.createDraft({ business: opts.business ?? "polar", contactId: c.id, lines: [{ title: "Услуга", qty: 1, priceCents: opts.price ?? 10000 }], vat: { mode: "off", rate: 0 } }, SYS);
  return (await S.issueInvoice(d.invoice.id, SYS)).full.invoice;
}
async function mkOrder(total: number, name = `Клиент ${++n}`) {
  const c = await mkContact(name);
  const [o] = await D().insert(T().orders).values({ number: 1000 + n, kind: "sewing", contactId: c.id, total: (total / 100).toFixed(2) }).returning();
  return o;
}

const HEAD = "Date;Counterparty;Details;Amount;Currency";
type Row = [string, string, string, string] | [string, string, string, string, string];
const fmt = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
const csvOf = (rows: Row[], head = HEAD) => Buffer.from([head, ...rows.map((r) => (r.length === 4 ? [...r, "EUR"] : r).join(";"))].join("\n") + "\n");
async function load(buf: Buffer, over: Partial<{ business: "polar" | "homestory" | null; session: import("@/lib/auth").Session; name: string }> = {}) {
  const a = CSV.analyzeCsv(buf);
  return B.importStatement(over.session ?? OWNER(), { buf, fileName: over.name ?? "t.csv", business: over.business ?? null, mapping: a.mapping, profile: a.profile });
}
const lines = async (statementId: string) => (await D().select().from(T().bankLines).where(eq(T().bankLines.statementId, statementId)).orderBy(T().bankLines.bookedOn, T().bankLines.amountCents));
const payments = () => D().select().from(T().payments);
const refreshInv = async (id: string) => (await S.getInvoice(id)).invoice;
const fx = (f: string) => readFileSync(join(__dirname, "fixtures/bank", f));

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); B = await import("@/lib/bank/service"); CSV = await import("@/lib/bank/csv");
  S = await import("@/lib/billing/service"); settings = await import("@/lib/settings"); flags = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  flags.clearFeatureFlagCache();
  await settings.setSetting("money.seller", { name: "SIA Test", regNo: "40000000000", vatNo: "", address: "Rīga", phone: "", email: "", iban: IBAN, bank: "Test banka" });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("import and idempotency", () => {
  it("camt.053 fixture: one statement, raw lines, period, account; nothing is applied by the import", async () => {
    const inv = await mkInvoice({ price: 36300 });
    const r = await B.importStatement(OWNER(), { buf: fx("camt053-basic.xml"), fileName: "camt.xml", business: null });
    expect(r).toMatchObject({ knownFile: false, total: 3, added: 3, duplicates: 0, periodFrom: "2026-10-01", periodTo: "2026-10-31" });
    const [st] = await D().select().from(T().bankStatements);
    expect(st).toMatchObject({ format: "camt053", accountIban: IBAN, lineCount: 3, newCount: 3, openingCents: 100000, closingCents: 122850 });
    const ls = await lines(st.id);
    expect(ls.map((l) => l.status)).toEqual(["open", "open", "open"]);
    expect(await payments()).toHaveLength(0);
    expect((await refreshInv(inv.id)).paidCents).toBe(0);
    const audit = await D().select().from(T().auditLog).where(eq(T().auditLog.entityType, "bank_statement"));
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit[0].changes)).not.toMatch(/Testa|Klients/); // no names in the audit
  });

  it("the same file twice adds nothing; an overlapping period adds only the new lines; two identical lines of a day stay two", async () => {
    const a = csvOf([["05.11.2026", "A", "x", "10,00"], ["05.11.2026", "A", "x", "10,00"], ["06.11.2026", "B", "y", "5,00"]]);
    const r1 = await load(a);
    expect(r1).toMatchObject({ added: 3, duplicates: 0 });
    const r2 = await load(a);
    expect(r2).toMatchObject({ knownFile: true, added: 0, statementId: r1.statementId });
    const b = csvOf([["05.11.2026", "A", "x", "10,00"], ["05.11.2026", "A", "x", "10,00"], ["06.11.2026", "B", "y", "5,00"], ["07.11.2026", "C", "z", "7,00"]]);
    const r3 = await load(b);
    expect(r3).toMatchObject({ knownFile: false, added: 1, duplicates: 3 });
    expect((await D().select().from(T().bankLines)).length).toBe(4);
    expect((await D().select().from(T().bankStatements)).length).toBe(2);
    expect(r3.warnings.join()).toMatch(/не продублированы: 3/);
  });

  it("parallel upload of the same file creates one statement", async () => {
    const a = csvOf([["05.11.2026", "A", "x", "10,00"]]);
    const rs = await Promise.all([load(a), load(a), load(a)]);
    expect(new Set(rs.map((r) => r.statementId)).size).toBe(1);
    expect((await D().select().from(T().bankLines)).length).toBe(1);
  });

  it("a saved profile is stored and picked next time; the wizard preview reports totals and the mapping", async () => {
    const buf = Buffer.from("Zeit;Wer;Betrag;Zweck\n05.11.2026;Fritz;12,00;Test\n");
    const mapping = { date: "Zeit", amount: "Betrag", counterparty: "Wer", purpose: ["Zweck"] };
    await B.importStatement(OWNER(), { buf, fileName: "de.csv", business: null, mapping, saveProfileAs: "Немецкий" });
    expect((await B.savedProfiles()).map((p) => p.name)).toEqual(["Немецкий"]);
    const pv = await B.previewFile(Buffer.from("Zeit;Wer;Betrag;Zweck\n06.11.2026;Hans;1,00;T\n"), "n.csv");
    expect(pv.csv?.profile).toBe("Немецкий");
    expect(pv.summary?.count).toBe(1);
    const pc = await B.previewFile(fx("camt053-basic.xml"), "c.xml");
    expect(pc.summary).toMatchObject({ count: 3, incomingCents: 36300, outgoingCents: 4550 });
    const bad = await B.previewFile(Buffer.from("A;B\n1;2\n"), "x.csv");
    expect(bad.error).toMatch(/Не указано|дата/);
  });

  it("refuses a statement of another business than the user works in", async () => {
    await expect(load(csvOf([["05.11.2026", "A", "x", "10,00"]]), { business: "homestory", session: sess("manager", ["polar"], { finance: true }) })).rejects.toThrow(/Нет доступа/);
  });
});

describe("matching and applying", () => {
  it("exact: number in the purpose + the exact balance → high, applied only by «Подтвердить все точные», as an ordinary payment", async () => {
    const inv = await mkInvoice({ price: 12100, name: "Мария Тестова" });
    const r = await load(csvOf([["05.11.2026", "Maria Testova", `Apmaksa ${inv.number}`, fmt(12100)]]));
    const view = await B.listLines(OWNER(), r.statementId);
    expect(view.lines[0].suggestions[0]).toMatchObject({ type: "invoice", id: inv.id, confidence: "high", exact: true });
    expect((await refreshInv(inv.id)).paidCents).toBe(0); // listing never applies
    const plan = await B.exactPlan(OWNER(), r.statementId);
    expect(plan).toMatchObject({ count: 1, cents: 12100 });
    const res = await B.confirmExact(OWNER(), r.statementId);
    expect(res).toMatchObject({ applied: 1, appliedCents: 12100, skipped: [] });
    const after = await refreshInv(inv.id);
    expect(after).toMatchObject({ status: "paid", paidCents: 12100 });
    const [p] = await payments();
    expect(p).toMatchObject({ method: "transfer", invoiceId: inv.id, kind: "payment" });
    const [l] = await lines(r.statementId);
    expect(l).toMatchObject({ status: "matched", paymentId: p.id, invoiceId: inv.id });
    expect(p.clientKey).toBe(`bank:${l.accountIban || "-"}:${l.id}`);
    expect(p.note).toMatch(/^Банк:/);
    expect(p.paidAt.toISOString()).toBe("2026-11-05T10:00:00.000Z"); // noon of the booking day in Riga (UTC+2)
    const audit = await D().select().from(T().auditLog).where(and(eq(T().auditLog.entityType, "bank_line"), eq(T().auditLog.entityId, l.id)));
    expect(audit).toHaveLength(1);
  });

  it("«Подтвердить все точные» does not touch partial, name-only and amount-only matches; the second run applies nothing", async () => {
    const a = await mkInvoice({ price: 10000, name: "Анна Первая" }), b = await mkInvoice({ price: 20000, name: "Борис Второй" });
    const c = await mkInvoice({ price: 30000, name: "Виктор Третий" }), d = await mkInvoice({ price: 40000, name: "Галина Четвёртая" });
    const r = await load(csvOf([
      ["01.11.2026", "Anna Pirma", `par ${a.number}`, fmt(10000)], // exact
      ["02.11.2026", "Boris Otrais", `par ${b.number}`, fmt(5000)], // number, part of the balance
      ["03.11.2026", "Виктор Третий", "avanss", fmt(30000)], // name + amount, no number
      ["04.11.2026", "Nezinams", "bez numura", fmt(40000)], // amount only
    ]));
    const res = await B.confirmExact(OWNER(), r.statementId);
    expect(res.applied).toBe(1);
    expect((await refreshInv(a.id)).status).toBe("paid");
    for (const x of [b, c, d]) expect((await refreshInv(x.id)).paidCents).toBe(0);
    expect((await payments()).length).toBe(1);
    expect((await lines(r.statementId)).map((l) => l.status)).toEqual(["matched", "open", "open", "open"]);
    expect(await B.confirmExact(OWNER(), r.statementId)).toMatchObject({ applied: 0 });
    const v = await B.listLines(OWNER(), r.statementId, { state: "open" });
    expect(v.lines.map((l) => l.suggestions[0]?.confidence ?? null).sort()).toEqual(["low", "medium", "medium"]);
  });

  it("partial payments: a part by hand → invoice «partial»; the remainder with the number is exact and closes it", async () => {
    const inv = await mkInvoice({ price: 30000 });
    const r = await load(csvOf([["01.11.2026", "Pl", `${inv.number} avanss`, fmt(10000)], ["09.11.2026", "Pl", `${inv.number} atlikums`, fmt(20000)]]));
    const [first, second] = await lines(r.statementId);
    expect((await B.listLines(OWNER(), r.statementId)).lines.find((l) => l.id === first.id)!.suggestions[0]).toMatchObject({ confidence: "medium", exact: false });
    expect((await B.exactPlan(OWNER(), r.statementId)).items).toEqual([]); // both are partial while the invoice is unpaid
    await B.applyLine(OWNER(), first.id, { type: "invoice", id: inv.id });
    expect(await refreshInv(inv.id)).toMatchObject({ status: "partial", paidCents: 10000 });
    expect((await B.exactPlan(OWNER(), r.statementId)).items.map((i) => i.lineId)).toEqual([second.id]);
    expect(await B.confirmExact(OWNER(), r.statementId)).toMatchObject({ applied: 1 });
    expect(await refreshInv(inv.id)).toMatchObject({ status: "paid", paidCents: 30000 });
  });

  it("nothing in common → no suggestions, the line stays open", async () => {
    await mkInvoice({ price: 12100, name: "Мария Тестова" });
    const r = await load(csvOf([["05.11.2026", "Cits Cilveks", "dāvana", fmt(777)]]));
    const v = await B.listLines(OWNER(), r.statementId);
    expect(v.lines[0].suggestions).toEqual([]);
    expect(v.lines[0].status).toBe("open");
  });

  it("two lines for the same exact invoice: the plan promises the balance once; the second is never applied", async () => {
    const inv = await mkInvoice({ price: 10000 });
    const r = await load(csvOf([["05.11.2026", "P", inv.number!, fmt(10000)], ["06.11.2026", "P", inv.number!, fmt(10000)]]));
    expect((await B.exactPlan(OWNER(), r.statementId)).count).toBe(1);
    expect(await B.confirmExact(OWNER(), r.statementId)).toMatchObject({ applied: 1 });
    expect((await payments()).length).toBe(1);
    expect((await refreshInv(inv.id)).paidCents).toBe(10000);
  });

  it("double application: same target is a no-op duplicate, another target is refused, parallel clicks make one payment", async () => {
    const inv = await mkInvoice({ price: 10000 }), other = await mkInvoice({ price: 10000 });
    const r = await load(csvOf([["05.11.2026", "P", inv.number!, fmt(10000)]]));
    const [l] = await lines(r.statementId);
    const rs = await Promise.allSettled(Array.from({ length: 5 }, () => B.applyLine(OWNER(), l.id, { type: "invoice", id: inv.id })));
    expect(rs.every((x) => x.status === "fulfilled")).toBe(true);
    expect((await payments()).length).toBe(1);
    expect(rs.filter((x) => x.status === "fulfilled" && !(x.value as { duplicate: boolean }).duplicate)).toHaveLength(1);
    await expect(B.applyLine(OWNER(), l.id, { type: "invoice", id: other.id })).rejects.toThrow(/уже применена/);
    expect((await refreshInv(other.id)).paidCents).toBe(0);
    expect((await payments()).length).toBe(1);
  });

  it("two lines racing for one invoice: only the balance is paid, the overpaying one is refused and stays open", async () => {
    const inv = await mkInvoice({ price: 10000 });
    const r = await load(csvOf([["05.11.2026", "P", inv.number!, fmt(10000)], ["05.11.2026", "P", inv.number!, fmt(6000)]]));
    const ls = await lines(r.statementId);
    const rs = await Promise.allSettled(ls.map((l) => B.applyLine(OWNER(), l.id, { type: "invoice", id: inv.id })));
    expect(rs.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((await refreshInv(inv.id)).paidCents).toBeLessThanOrEqual(10000);
    expect((await payments()).length).toBe(1);
    expect((await lines(r.statementId)).filter((l) => l.status === "open")).toHaveLength(1);
  });

  it("overpayment and foreign currency are refused with a clear text; the line stays open and nothing is recorded", async () => {
    const inv = await mkInvoice({ price: 10000 });
    const r = await load(csvOf([["05.11.2026", "P", inv.number!, fmt(15000)], ["06.11.2026", "P", inv.number!, fmt(10000), "USD"]]));
    const [a, b] = await lines(r.statementId);
    await expect(B.applyLine(OWNER(), a.id, { type: "invoice", id: inv.id })).rejects.toThrow(/больше остатка/);
    await expect(B.applyLine(OWNER(), b.id, { type: "invoice", id: inv.id })).rejects.toThrow(/только в евро/);
    expect(await payments()).toHaveLength(0);
    expect((await lines(r.statementId)).map((l) => l.status)).toEqual(["open", "open"]);
  });

  it("a draft invoice cannot be paid from the bank; the claim is released after a refusal", async () => {
    const draft = await S.createDraft({ business: "polar", contactId: (await mkContact()).id, lines: [{ title: "X", qty: 1, priceCents: 1000 }], vat: { mode: "off", rate: 0 } }, SYS);
    const r = await load(csvOf([["05.11.2026", "P", "x", "10,00"]]));
    const [l] = await lines(r.statementId);
    await expect(B.applyLine(OWNER(), l.id, { type: "invoice", id: draft.invoice.id })).rejects.toThrow(/выставленному/);
    expect((await lines(r.statementId))[0].status).toBe("open");
  });

  it("an order with a balance: partial prepayment from the bank goes through recordPayment (journal, order paid)", async () => {
    const o = await mkOrder(50000, "Ольга Заказова");
    const r = await load(csvOf([["05.11.2026", "Olga Zakazova", `pasūtījums Nr. ${o.number}`, fmt(25000)]]));
    const v = await B.listLines(OWNER(), r.statementId);
    expect(v.lines[0].suggestions[0]).toMatchObject({ type: "order", id: o.id, exact: false, applicable: true });
    expect((await B.exactPlan(OWNER(), r.statementId)).count).toBe(0);
    await B.applyLine(OWNER(), v.lines[0].id, { type: "order", id: o.id });
    const [p] = await payments();
    expect(p).toMatchObject({ orderId: o.id, method: "transfer", kind: "prepay" });
    const [ord] = await D().select().from(T().orders).where(eq(T().orders.id, o.id));
    expect(Number(ord.paid)).toBe(250);
    await expect(B.applyLine(OWNER(), v.lines[0].id, { type: "order", id: o.id })).resolves.toMatchObject({ duplicate: true });
  });
});

describe("outgoing lines", () => {
  it("suggests an existing expense and a category; creating an expense from the line is idempotent and links the line", async () => {
    await D().insert(T().expenses).values({ status: "confirmed", spentOn: "2026-10-30", amountCents: 4500, supplier: "SIA Testa Audumi", category: "materials", method: "transfer" });
    const r = await load(csvOf([["01.11.2026", "SIA Testa Audumi", "rēķins", `-${fmt(4500)}`], ["02.11.2026", "Latvenergo AS", "Elektrība oktobris", `-${fmt(3300)}`]]));
    const v = await B.listLines(OWNER(), r.statementId);
    const one = v.lines.find((l) => l.counterparty === "SIA Testa Audumi")!, two = v.lines.find((l) => l.counterparty === "Latvenergo AS")!;
    expect(one.suggestions[0]).toMatchObject({ type: "expense", confidence: "high" });
    expect(one.category).toMatchObject({ key: "materials" });
    expect(two.suggestions).toEqual([]);
    expect(two.category).toMatchObject({ key: "utilities" });
    const made = await B.createExpenseFromLine(OWNER(), two.id, { category: "utilities" });
    expect(made.status).toBe("confirmed");
    const [e] = await D().select().from(T().expenses).where(eq(T().expenses.id, made.expenseId));
    expect(e).toMatchObject({ amountCents: 3300, category: "utilities", method: "transfer", spentOn: "2026-11-02", supplier: "Latvenergo AS", clientKey: `bank:${two.id}` });
    expect((await lines(r.statementId)).find((l) => l.id === two.id)).toMatchObject({ status: "matched", expenseId: e.id });
    expect(await B.createExpenseFromLine(OWNER(), two.id, { category: "utilities" })).toMatchObject({ expenseId: e.id });
    expect((await D().select().from(T().expenses)).length).toBe(2);
  });

  it("linking: amount must match; one expense serves one line; an incoming line cannot create an expense", async () => {
    const [e] = await D().insert(T().expenses).values({ status: "confirmed", spentOn: "2026-11-01", amountCents: 1000, supplier: "X", category: "other", method: "transfer" }).returning();
    const r = await load(csvOf([["01.11.2026", "X", "a", "-10,00"], ["01.11.2026", "X", "b", "-10,00"], ["01.11.2026", "X", "c", "-11,00"], ["02.11.2026", "Y", "in", "5,00"]]));
    const ls = await lines(r.statementId);
    const neg10 = ls.filter((l) => l.amountCents === -1000), neg11 = ls.find((l) => l.amountCents === -1100)!, pos = ls.find((l) => l.amountCents > 0)!;
    await expect(B.linkExpenseToLine(OWNER(), neg11.id, e.id)).rejects.toThrow(/не совпадает/);
    await B.linkExpenseToLine(OWNER(), neg10[0].id, e.id);
    await expect(B.linkExpenseToLine(OWNER(), neg10[1].id, e.id)).rejects.toThrow(/уже связан|уже обработана/);
    expect((await lines(r.statementId)).find((l) => l.id === neg10[1].id)!.status).toBe("open");
    await expect(B.createExpenseFromLine(OWNER(), pos.id, { category: "other" })).rejects.toThrow(/только из исходящей/);
    await expect(B.applyLine(OWNER(), neg11.id, { type: "invoice", id: (await mkInvoice()).id })).rejects.toThrow(/исходящая/);
  });

  it("an expense above the approval threshold made by a non-approver waits for a decision, the line is still linked", async () => {
    const mgr = sess("manager", ["polar", "homestory"], { finance: true });
    const r = await load(csvOf([["02.11.2026", "Big Supplier", "iekārta", "-500,00"]]), { session: mgr });
    const [l] = await lines(r.statementId);
    const made = await B.createExpenseFromLine(mgr, l.id, { category: "equipment" });
    expect(made.status).toBe("needs_approval");
    expect(made.approvalId).toBeTruthy();
    expect((await lines(r.statementId))[0]).toMatchObject({ status: "matched", expenseId: made.expenseId });
  });

  it("a refused expense (bad category) releases the line", async () => {
    const r = await load(csvOf([["02.11.2026", "S", "x", "-5,00"]]));
    const [l] = await lines(r.statementId);
    await expect(B.createExpenseFromLine(OWNER(), l.id, { category: "no-such-category" })).rejects.toThrow(/категорию/);
    expect((await lines(r.statementId))[0]).toMatchObject({ status: "open", expenseId: null });
  });
});

describe("ignore, reopen, delete, progress, discrepancies", () => {
  it("«не относится к бизнесу» marks and can be reverted; a matched line cannot be marked; an ignored one cannot be applied", async () => {
    const inv = await mkInvoice({ price: 1000 });
    const r = await load(csvOf([["05.11.2026", "Private", "dinner", "-20,00"], ["05.11.2026", "P", inv.number!, "10,00"]]));
    const [a, b] = await lines(r.statementId);
    await B.ignoreLine(OWNER(), a.id);
    expect((await lines(r.statementId)).find((l) => l.id === a.id)).toMatchObject({ status: "ignored", ignoredReason: "Не относится к бизнесу" });
    await expect(B.ignoreLine(OWNER(), a.id)).rejects.toThrow(/уже помечена/);
    await B.reopenLine(OWNER(), a.id);
    expect((await lines(r.statementId)).find((l) => l.id === a.id)!.status).toBe("open");
    await B.applyLine(OWNER(), b.id, { type: "invoice", id: inv.id });
    await expect(B.ignoreLine(OWNER(), b.id)).rejects.toThrow(/уже сопоставлена/);
    await B.ignoreLine(OWNER(), a.id);
    await expect(B.createExpenseFromLine(OWNER(), a.id, { category: "other" })).rejects.toThrow(/не относится/i);
  });

  it("progress per statement and the list of periods", async () => {
    const inv = await mkInvoice({ price: 1000 });
    const r = await load(csvOf([["05.11.2026", "P", inv.number!, "10,00"], ["06.11.2026", "x", "y", "-1,00"], ["07.11.2026", "x", "y", "-2,00"]]));
    const ls = await lines(r.statementId);
    await B.applyLine(OWNER(), ls.find((l) => l.amountCents === 1000)!.id, { type: "invoice", id: inv.id });
    await B.ignoreLine(OWNER(), ls.find((l) => l.amountCents === -100)!.id);
    const [row] = await B.listStatements(OWNER());
    expect(row).toMatchObject({ total: 3, matched: 1, ignored: 1, open: 1, openCents: 200 });
  });

  it("a statement with applied lines cannot be deleted; one without can (wrong mapping), and the lines go with it", async () => {
    const inv = await mkInvoice({ price: 1000 });
    const r = await load(csvOf([["05.11.2026", "P", inv.number!, "10,00"]]));
    await B.applyLine(OWNER(), (await lines(r.statementId))[0].id, { type: "invoice", id: inv.id });
    await expect(B.deleteStatement(OWNER(), r.statementId)).rejects.toThrow(/уже сопоставлено строк: 1/);
    const r2 = await load(csvOf([["08.11.2026", "Z", "q", "3,00"]]));
    await B.deleteStatement(OWNER(), r2.statementId);
    expect((await D().select().from(T().bankStatements)).length).toBe(1);
    expect((await D().select().from(T().bankLines).where(eq(T().bankLines.statementId, r2.statementId))).length).toBe(0);
  });

  it("discrepancies: open lines, hand-typed transfers and transfer expenses that the statement does not explain", async () => {
    const inv = await mkInvoice({ price: 5000 });
    await S.markInvoicePaid(inv.id, { amountCents: 5000, method: "transfer", paidAt: new Date("2026-11-04T10:00:00Z") }, { id: null, name: "t" }); // typed by hand
    await D().insert(T().expenses).values({ status: "confirmed", spentOn: "2026-11-05", amountCents: 700, supplier: "Q", category: "other", method: "transfer" });
    await load(csvOf([["01.11.2026", "a", "b", "10,00"], ["09.11.2026", "a", "b", "-3,00"], ["10.11.2026", "a", "b", "1,00", "USD"]]));
    const d = await B.discrepancies(OWNER());
    expect(d.openIncoming).toEqual({ count: 1, cents: 1000 });
    expect(d.openOutgoing).toEqual({ count: 1, cents: 300 });
    expect(d.foreignOpen).toBe(1);
    expect(d.manualPaymentsNoLine).toEqual({ count: 1, cents: 5000 });
    expect(d.expensesNoLine).toEqual({ count: 1, cents: 700 });
    expect([d.periodFrom, d.periodTo]).toEqual(["2026-11-01", "2026-11-10"]);
  });

  it("search for a target: by number, by client name, HomeStory orders by number", async () => {
    const inv = await mkInvoice({ price: 1000, name: "Ирина Поискова" });
    const o = await mkOrder(9000, "Пётр Заказов");
    expect((await B.searchTargets(OWNER(), "Поисков", null)).map((x) => x.id)).toContain(inv.id);
    expect((await B.searchTargets(OWNER(), inv.number!, null)).map((x) => x.id)).toContain(inv.id);
    expect((await B.searchTargets(OWNER(), String(o.number), null)).map((x) => x.id)).toContain(o.id);
    expect(await B.searchTargets(OWNER(), "a", null)).toEqual([]);
  });
});

describe("rights and business scope", () => {
  it("API: staff, a manager without the flag and a read-only viewer get 403, a manager with the flag imports, the feature flag off gives 404", async () => {
    const spy = vi.spyOn(auth, "requireSession");
    const imp = await import("@/app/api/money/bank/import/route");
    const req = (buf: Buffer) => { const fd = new FormData(); fd.set("file", new File([new Uint8Array(buf)], "x.xml")); return new Request("https://polar.example.com/api/money/bank/import", { method: "POST", body: fd }); };
    for (const s of [sess("staff"), sess("manager"), sess("viewer", ["polar", "homestory"], { finance: true })]) { spy.mockResolvedValue(s); expect((await imp.POST(req(fx("camt053-basic.xml")))).status).toBe(403); }
    spy.mockResolvedValue(sess("manager", ["polar", "homestory"], { finance: true }));
    expect((await imp.POST(req(fx("camt053-basic.xml")))).status).toBe(201);
    spy.mockResolvedValue(OWNER());
    await flags.setFeatureFlag("money.bank", false);
    expect((await imp.POST(req(fx("camt053-batch.xml")))).status).toBe(404);
    await flags.setFeatureFlag("money.bank", true);
    expect((await imp.POST(req(fx("camt053-batch.xml")))).status).toBe(201);
    expect((await imp.POST(req(fx("camt053-batch.xml")))).status).toBe(200); // the same file: nothing new
  });

  it("generic entity rules: statement and line history need the finance flag", async () => {
    const { can } = await import("@/lib/auth/can");
    for (const type of ["bank_statement", "bank_line"]) {
      expect(can(sess("manager"), "entity.read", { type })).toBe(false);
      expect(can(sess("manager", ["polar", "homestory"], { finance: true }), "entity.read", { type })).toBe(true);
      expect(can(sess("staff"), "entity.read", { type })).toBe(false);
    }
    expect(can(sess("staff"), "finance.read", { type: "bank_statement" })).toBe(false);
  });

  it("a statement of one business is invisible and unusable for a user of the other; a shared statement works only on own invoices", async () => {
    const hs = await mkInvoice({ business: "homestory", price: 1000 }), pr = await mkInvoice({ business: "polar", price: 1000 });
    const rHs = await load(csvOf([["05.11.2026", "A", hs.number!, "10,00"]]), { business: "homestory" });
    const polarOnly = sess("manager", ["polar"], { finance: true });
    expect((await B.listStatements(polarOnly)).map((s) => s.id)).not.toContain(rHs.statementId);
    await expect(B.getStatement(polarOnly, rHs.statementId)).rejects.toThrow(/Нет доступа/);
    await expect(B.applyLine(polarOnly, (await lines(rHs.statementId))[0].id, { type: "invoice", id: hs.id })).rejects.toThrow(/Нет доступа/);
    const rShared = await load(csvOf([["06.11.2026", "A", `${hs.number} ${pr.number}`, "10,00"]]), { business: null });
    const sharedLine = (await lines(rShared.statementId))[0];
    const offered = (await B.listLines(polarOnly, rShared.statementId)).lines[0].suggestions;
    expect(offered.map((s) => s.id)).toEqual([pr.id]); // the HomeStory invoice is never offered to a Polar-only user
    await expect(B.applyLine(polarOnly, sharedLine.id, { type: "invoice", id: hs.id })).rejects.toThrow(/Нет доступа/);
    await B.applyLine(polarOnly, sharedLine.id, { type: "invoice", id: pr.id });
    expect((await refreshInv(pr.id)).status).toBe("paid");
  });

  it("a statement of a business is not applied to the other business's invoice", async () => {
    const hs = await mkInvoice({ business: "homestory", price: 1000 });
    const r = await load(csvOf([["05.11.2026", "A", hs.number!, "10,00"]]), { business: "polar" });
    await expect(B.applyLine(OWNER(), (await lines(r.statementId))[0].id, { type: "invoice", id: hs.id })).rejects.toThrow(/другому бизнесу/);
  });
});

describe("hostile and broken files at the API", () => {
  const post = async (body: BodyInit | null, headers: Record<string, string> = {}) => {
    const spy = vi.spyOn(auth, "requireSession"); spy.mockResolvedValue(OWNER());
    const imp = await import("@/app/api/money/bank/import/route");
    return imp.POST(new Request("https://polar.example.com/api/money/bank/import", { method: "POST", body, headers }));
  };
  const file = (buf: Buffer | Uint8Array, name = "x.csv") => { const fd = new FormData(); fd.set("file", new File([new Uint8Array(buf)], name)); return fd; };

  it("over 5 MB → 413 (by size, and by the Content-Length header before buffering); empty → 400; garbage → 422 with Russian text; Excel → 422", async () => {
    expect((await post(file(Buffer.alloc(5 * 1024 * 1024 + 10, 65)))).status).toBe(413);
    expect((await post(file(Buffer.from("a")), { "content-length": String(50 * 1024 * 1024) })).status).toBe(413);
    expect((await post(new FormData())).status).toBe(400);
    const g = await post(file(Buffer.from("this is not a statement at all\n")));
    expect(g.status).toBe(422);
    expect(((await g.json()) as { error: string }).error).toMatch(/нет строк с операциями|Не указано/);
    const x = await post(file(Buffer.from([0x50, 0x4b, 3, 4, 20, 0]), "s.xlsx"));
    expect(x.status).toBe(422);
    expect(((await x.json()) as { error: string }).error).toMatch(/Excel/);
    const bad = await post(file(Buffer.from("<Document><Stmt><Ntry>"), "b.xml"));
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as { error: string }).error).toMatch(/XML|тег|нет ни одной/);
    expect((await dbm.db().select().from(T().bankStatements)).length).toBe(0);
  });

  it("a broken mapping JSON is a 400; more than 20 000 operations in a file are refused with a clear text", async () => {
    const fd = file(Buffer.from("Date;Amount\n01.11.2026;1,00\n"));
    fd.set("mapping", "{not json");
    expect((await post(fd)).status).toBe(400);
    const rows = ["Date;Counterparty;Details;Amount", ...Array.from({ length: 21_000 }, (_, i) => `0${1 + (i % 9)}.11.2026;C${i};d${i};1,00`)].join("\n");
    const res = await post(file(Buffer.from(rows)));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toMatch(/больше 20\s000 операций/);
  });
});

describe("privacy", () => {
  it("the bank code never imports the AI gateway and the statement text is not sent anywhere", async () => {
    const { readdirSync, readFileSync: rf, statSync } = await import("node:fs");
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
    const files = [...walk("src/lib/bank"), ...walk("src/app/api/money/bank"), "src/components/money/bank-upload.tsx", "src/components/money/bank-line-actions.tsx"];
    for (const f of files) {
      const src = rf(f, "utf8");
      expect(src, f).not.toMatch(/from ["'](@\/lib\/ai|\.\.\/ai)/);
      expect(src, f).not.toMatch(/api\.anthropic|generativelanguage|runAgent|fetch\(["']https?:/);
    }
  });
});
