/**
 * Bank statement import and matching (wave 6A). Rights are checked by the callers (routes: `financeSession`); this module
 * checks business scope. Nothing here talks to an outside service and no statement text goes to the AI.
 *
 * - Import: parse (camt.053 / CSV) → one `bank_statements` row per file (the same file twice = the same statement), lines with a
 *   unique `dedupe_key`: a repeated period adds nothing.
 * - Applying a line is always a person's click (or «Подтвердить все точные», which only takes invoice-number + exact-balance
 *   matches): it creates an ordinary payment through `markInvoicePaid` / `recordPayment` with `clientKey = bank:<iban>:<line id>`.
 *   A line is claimed atomically (`open → matched`) BEFORE the payment, so a double click or two tabs cannot pay twice.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import type { BankLine, BankStatement, Business, CsvMapping } from "../db/schema";
import { NotFound, UserError } from "../crm/errors";
import { getSetting } from "../settings";
import { mutate, userActor, withTx } from "../mutate";
import { recordPayment } from "../crm/payments";
import { saveExpense } from "../billing/expenses";
import { markInvoicePaid } from "../billing/service";
import { fmtMoney, toCents } from "../money";
import { parseRigaLocal } from "../time";
import { analyzeCsv, BUILTIN_PROFILES, type CsvAnalysis, type SavedProfile } from "./csv";
import { dedupeKeys, parseStatement, sha256, sniffFormat, summarize } from "./parse";
import { parseCamt } from "./camt";
import { suggestCategory, suggestExpenseLinks, suggestForIncoming, type ExpenseCand, type InvoiceCand, type MatchLine, type OrderCand, type Suggestion } from "./match";
import { MAX_FILE_BYTES } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const T = schema;

// ------------------------------------------------------------------ scope / locks

function assertBusiness(session: Pick<Session, "businesses">, business: Business | null | undefined) {
  if (business && !session.businesses.includes(business)) throw new UserError("Нет доступа к этому бизнесу.", 403);
}

/** In-process queue per key: two clicks on the same invoice are applied one after another, so the balance check is always fresh. */
const chains = new Map<string, Promise<unknown>>();
async function serial<R>(key: string, fn: () => Promise<R>): Promise<R> {
  const prev = chains.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  chains.set(key, tail);
  try { return await run; } finally { if (chains.get(key) === tail) chains.delete(key); }
}

const noonRiga = (day: string) => parseRigaLocal(`${day}T12:00`);
const clientKeyOf = (l: Pick<BankLine, "id" | "accountIban">) => `bank:${l.accountIban || "-"}:${l.id}`;
const toMatchLine = (l: BankLine): MatchLine => ({ id: l.id, bookedOn: l.bookedOn, amountCents: l.amountCents, currency: l.currency, counterparty: l.counterparty, purpose: l.purpose, reference: l.reference });

// ------------------------------------------------------------------ profiles

export async function savedProfiles(): Promise<SavedProfile[]> {
  return (await db().select().from(T.bankProfiles).orderBy(asc(T.bankProfiles.name))).map((p) => ({ id: p.id, name: p.name, mapping: p.mapping }));
}

export async function deleteProfile(id: string, session: Session): Promise<void> {
  if (!isId(id)) throw new NotFound("Профиль не найден.");
  await withTx(async (tx) => {
    const [p] = await tx.delete(T.bankProfiles).where(eq(T.bankProfiles.id, id)).returning();
    if (!p) throw new NotFound("Профиль не найден.");
    await mutate(tx, { entityType: "bank_profile", entityId: id, action: "delete", actor: userActor(session.userId), changes: { name: [p.name, null] } });
  });
}

// ------------------------------------------------------------------ preview / import

export type Preview = {
  format: "camt053" | "csv"; fileName: string; bytes: number; knownFile: boolean;
  summary?: ReturnType<typeof summarize>;
  csv?: CsvAnalysis & { builtin: { key: string; label: string }[]; saved: { id?: string; name: string }[] };
  error?: string;
};

/** Wizard step 1: what the file is. For camt.053 it parses completely; for CSV it proposes a mapping and, if usable, shows the totals it would give. */
export async function previewFile(buf: Buffer, fileName: string, mapping?: CsvMapping): Promise<Preview> {
  if (buf.length > MAX_FILE_BYTES) throw new UserError("Файл больше 5 МБ. Скачайте выписку за более короткий период.", 422);
  const format = sniffFormat(buf);
  const [known] = await db().select({ id: T.bankStatements.id }).from(T.bankStatements).where(eq(T.bankStatements.fileSha256, sha256(buf)));
  const base = { format, fileName, bytes: buf.length, knownFile: !!known } as const;
  if (format === "camt053") return { ...base, summary: summarize(parseCamt(buf)) };
  const saved = await savedProfiles();
  const analysis = analyzeCsv(buf, saved, mapping?.delimiter);
  const use = mapping ?? analysis.mapping;
  let summary: Preview["summary"]; let error: string | undefined;
  try { summary = summarize(parseStatement(buf, use)); } catch (e) { if (e instanceof UserError) error = e.message; else throw e; }
  return { ...base, csv: { ...analysis, mapping: use, builtin: BUILTIN_PROFILES.map((p) => ({ key: p.key, label: p.label })), saved: saved.map((p) => ({ id: p.id, name: p.name })) }, summary, error };
}

export type ImportResult = { statementId: string; knownFile: boolean; total: number; added: number; duplicates: number; warnings: string[]; periodFrom: string | null; periodTo: string | null };

export async function importStatement(session: Session, p: { buf: Buffer; fileName: string; business: Business | null; mapping?: CsvMapping; profile?: string | null; saveProfileAs?: string | null }): Promise<ImportResult> {
  assertBusiness(session, p.business);
  if (p.buf.length > MAX_FILE_BYTES) throw new UserError("Файл больше 5 МБ. Скачайте выписку за более короткий период.", 422);
  // a CSV sent without a mapping (not through the wizard) is read with the best-matching profile
  const mapping = p.mapping ?? (sniffFormat(p.buf) === "csv" ? analyzeCsv(p.buf, await savedProfiles()).mapping : undefined);
  const parsed = parseStatement(p.buf, mapping, p.profile ?? null);
  const sha = sha256(p.buf);
  const [known] = await db().select().from(T.bankStatements).where(eq(T.bankStatements.fileSha256, sha));
  if (known) return { statementId: known.id, knownFile: true, total: parsed.lines.length, added: 0, duplicates: parsed.lines.length, warnings: ["Этот файл уже был загружен: ничего не добавлено."], periodFrom: known.periodFrom, periodTo: known.periodTo };
  const keys = dedupeKeys(parsed.lines, parsed.accountIban);
  const name = p.saveProfileAs?.trim().slice(0, 60) || null;
  if (name && mapping && parsed.format === "csv") {
    await db().insert(T.bankProfiles).values({ name, mapping, createdBy: session.userId }).onConflictDoUpdate({ target: T.bankProfiles.name, set: { mapping } });
  }
  return withTx(async (tx) => {
    const [st] = await tx.insert(T.bankStatements).values({
      business: p.business, format: parsed.format, fileName: p.fileName.slice(0, 200), fileSha256: sha, accountIban: parsed.accountIban, currency: parsed.currency,
      periodFrom: parsed.periodFrom, periodTo: parsed.periodTo, lineCount: parsed.lines.length, openingCents: parsed.openingCents, closingCents: parsed.closingCents,
      profile: p.profile ?? null, uploadedBy: session.userId,
    }).onConflictDoNothing({ target: T.bankStatements.fileSha256 }).returning();
    if (!st) { // the same file uploaded in parallel
      const [ex] = await tx.select().from(T.bankStatements).where(eq(T.bankStatements.fileSha256, sha));
      return { statementId: ex.id, knownFile: true, total: parsed.lines.length, added: 0, duplicates: parsed.lines.length, warnings: ["Этот файл уже был загружен: ничего не добавлено."], periodFrom: ex.periodFrom, periodTo: ex.periodTo };
    }
    let added = 0;
    for (let i = 0; i < parsed.lines.length; i += 400) {
      const chunk = parsed.lines.slice(i, i + 400).map((l, k) => ({
        statementId: st.id, accountIban: l.accountIban || parsed.accountIban, bookedOn: l.bookedOn, valueOn: l.valueOn, amountCents: l.amountCents, currency: l.currency,
        counterparty: l.counterparty.slice(0, 300), counterpartyIban: l.counterpartyIban.slice(0, 40), purpose: l.purpose.slice(0, 1000), reference: l.reference.slice(0, 200),
        bankRef: l.bankRef.slice(0, 200), dedupeKey: keys[i + k],
      }));
      const ins = await tx.insert(T.bankLines).values(chunk).onConflictDoNothing({ target: T.bankLines.dedupeKey }).returning({ id: T.bankLines.id });
      added += ins.length;
    }
    const duplicates = parsed.lines.length - added;
    await tx.update(T.bankStatements).set({ newCount: added, duplicateCount: duplicates }).where(eq(T.bankStatements.id, st.id));
    await mutate(tx, {
      entityType: "bank_statement", entityId: st.id, action: "create", actor: userActor(session.userId),
      changes: { format: [null, parsed.format], lines: [null, parsed.lines.length], added: [null, added], duplicates: [null, duplicates], period: [null, `${parsed.periodFrom}..${parsed.periodTo}`] },
    });
    const warnings = [...parsed.warnings];
    if (duplicates > 0) warnings.push(`Уже были в системе и не продублированы: ${duplicates}.`);
    return { statementId: st.id, knownFile: false, total: parsed.lines.length, added, duplicates, warnings, periodFrom: parsed.periodFrom, periodTo: parsed.periodTo };
  });
}

// ------------------------------------------------------------------ statements list

export type StatementRow = BankStatement & { open: number; matched: number; ignored: number; openCents: number; total: number };

const visible = (session: Pick<Session, "businesses">, biz?: Business): SQL | undefined => {
  const s = T.bankStatements;
  const allowed = session.businesses;
  if (biz) return and(sql`(${s.business} is null or ${s.business} = ${biz})`, allowed.includes(biz) ? undefined : sql`false`);
  return sql`(${s.business} is null or ${s.business} in (${sql.join(allowed.map((b) => sql`${b}`), sql`, `)}))`;
};

export async function listStatements(session: Pick<Session, "businesses">, biz?: Business): Promise<StatementRow[]> {
  if (!session.businesses.length) return [];
  const s = T.bankStatements, l = T.bankLines;
  const rows = await db().select({
    st: s,
    total: sql<number>`count(${l.id})::int`,
    open: sql<number>`count(${l.id}) filter (where ${l.status} = 'open')::int`,
    matched: sql<number>`count(${l.id}) filter (where ${l.status} = 'matched')::int`,
    ignored: sql<number>`count(${l.id}) filter (where ${l.status} = 'ignored')::int`,
    openCents: sql<number>`coalesce(sum(abs(${l.amountCents})) filter (where ${l.status} = 'open'), 0)::int`,
  }).from(s).leftJoin(l, eq(l.statementId, s.id)).where(visible(session, biz)).groupBy(s.id).orderBy(desc(sql`coalesce(${s.periodTo}, ${s.createdAt}::date)`), desc(s.createdAt)).limit(300);
  return rows.map((r) => ({ ...r.st, total: r.total, open: r.open, matched: r.matched, ignored: r.ignored, openCents: r.openCents }));
}

export async function getStatement(session: Pick<Session, "businesses">, id: string): Promise<StatementRow> {
  if (!isId(id)) throw new NotFound("Выписка не найдена.");
  const [r] = (await listStatementsById(id));
  if (!r) throw new NotFound("Выписка не найдена.");
  assertBusiness(session, r.business);
  return r;
}
async function listStatementsById(id: string): Promise<StatementRow[]> {
  const s = T.bankStatements, l = T.bankLines;
  const rows = await db().select({
    st: s, total: sql<number>`count(${l.id})::int`, open: sql<number>`count(${l.id}) filter (where ${l.status} = 'open')::int`,
    matched: sql<number>`count(${l.id}) filter (where ${l.status} = 'matched')::int`, ignored: sql<number>`count(${l.id}) filter (where ${l.status} = 'ignored')::int`,
    openCents: sql<number>`coalesce(sum(abs(${l.amountCents})) filter (where ${l.status} = 'open'), 0)::int`,
  }).from(s).leftJoin(l, eq(l.statementId, s.id)).where(eq(s.id, id)).groupBy(s.id);
  return rows.map((r) => ({ ...r.st, total: r.total, open: r.open, matched: r.matched, ignored: r.ignored, openCents: r.openCents }));
}

// ------------------------------------------------------------------ candidates and suggestions

type Ctx = { invoices: InvoiceCand[]; orders: OrderCand[]; expenses: ExpenseCand[]; past: { supplier: string; category: string }[]; categoryKeys: string[] };

async function loadCtx(business: Business | null, session: Pick<Session, "businesses">, outgoingAmounts: number[]): Promise<Ctx> {
  const i = T.invoices, c = T.contacts;
  const bizOk = business ? [business] : session.businesses;
  const invoices = bizOk.length ? (await db().select({
    id: i.id, number: i.number, business: i.business, orderId: i.orderId, total: i.totalCents, paid: i.paidCents, buyer: i.buyer, contactName: c.name,
  }).from(i).innerJoin(c, eq(c.id, i.contactId)).where(and(eq(i.kind, "invoice"), inArray(i.status, ["issued", "partial"]), inArray(i.business, bizOk), isNotNull(i.number))).orderBy(desc(i.createdAt)).limit(3000))
    .map((r) => ({ id: r.id, number: r.number!, business: r.business, orderId: r.orderId, totalCents: r.total, paidCents: r.paid, buyerName: r.buyer?.name ?? "", contactName: r.contactName ?? "" })) : [];
  const o = T.orders;
  const orders = bizOk.includes("homestory") ? (await db().select({ id: o.id, number: o.number, total: o.total, paid: o.paid, name: c.name }).from(o).innerJoin(c, eq(c.id, o.contactId))
    .where(and(ne(o.stage, "cancelled"), sql`${o.total} > ${o.paid}`)).orderBy(desc(o.createdAt)).limit(2000))
    .map((r) => ({ id: r.id, number: r.number, totalCents: toCents(r.total), paidCents: toCents(r.paid), contactName: r.name ?? "" })) : [];
  const e = T.expenses, bl = T.bankLines;
  const amounts = [...new Set(outgoingAmounts)];
  const expenses = amounts.length ? (await db().select({ e, line: bl.id }).from(e).leftJoin(bl, eq(bl.expenseId, e.id))
    .where(and(inArray(e.status, ["confirmed", "needs_approval"]), inArray(e.amountCents, amounts)))).map((r) => ({
    id: r.e.id, supplier: r.e.supplier, amountCents: r.e.amountCents, spentOn: r.e.spentOn, category: r.e.category, status: r.e.status, linkedLineId: r.line ?? null })) : [];
  const past = await db().selectDistinct({ supplier: e.supplier, category: e.category }).from(e).where(and(eq(e.status, "confirmed"), ne(e.supplier, ""))).limit(3000);
  const categoryKeys = (await getSetting("money.expenseCategories")).map((x) => x.key);
  return { invoices, orders, expenses, past, categoryKeys };
}

export type LineView = BankLine & {
  suggestions: Suggestion[]; category: { key: string; reason: string } | null;
  target: { label: string; href: string } | null;
};

async function targetLabels(lines: BankLine[]): Promise<Map<string, { label: string; href: string }>> {
  const out = new Map<string, { label: string; href: string }>();
  const invIds = [...new Set(lines.map((l) => l.invoiceId).filter((x): x is string => !!x))];
  const ordIds = [...new Set(lines.filter((l) => l.orderId && !l.invoiceId).map((l) => l.orderId!))];
  const expIds = [...new Set(lines.map((l) => l.expenseId).filter((x): x is string => !!x))];
  if (invIds.length) for (const r of await db().select({ id: T.invoices.id, n: T.invoices.number }).from(T.invoices).where(inArray(T.invoices.id, invIds))) out.set("i" + r.id, { label: `Счёт ${r.n ?? ""}`.trim(), href: `/finance/invoices/${r.id}` });
  if (ordIds.length) for (const r of await db().select({ id: T.orders.id, n: T.orders.number }).from(T.orders).where(inArray(T.orders.id, ordIds))) out.set("o" + r.id, { label: `Заказ №${r.n}`, href: `/orders/${r.id}` });
  if (expIds.length) for (const r of await db().select({ id: T.expenses.id, s: T.expenses.supplier, a: T.expenses.amountCents, st: T.expenses.status }).from(T.expenses).where(inArray(T.expenses.id, expIds))) {
    out.set("e" + r.id, { label: `Расход ${r.s || "без поставщика"} ${eur(r.a)}${r.st === "needs_approval" ? " (ждёт решения)" : ""}`, href: `/finance/expenses/${r.id}` });
  }
  return out;
}

export type LineFilter = { state?: "open" | "matched" | "ignored" | "all"; dir?: "in" | "out"; page?: number; pageSize?: number };

export async function listLines(session: Pick<Session, "businesses">, statementId: string, f: LineFilter = {}): Promise<{ statement: StatementRow; lines: LineView[]; total: number; page: number; pages: number }> {
  const statement = await getStatement(session, statementId);
  const l = T.bankLines;
  const conds = [eq(l.statementId, statementId), f.state && f.state !== "all" ? eq(l.status, f.state) : undefined, f.dir === "in" ? sql`${l.amountCents} > 0` : f.dir === "out" ? sql`${l.amountCents} < 0` : undefined];
  const size = Math.min(Math.max(f.pageSize ?? 50, 1), 200);
  const [{ n }] = await db().select({ n: sql<number>`count(*)::int` }).from(l).where(and(...conds));
  const pages = Math.max(1, Math.ceil(n / size));
  const page = Math.min(Math.max(f.page ?? 1, 1), pages);
  const rows = await db().select().from(l).where(and(...conds)).orderBy(desc(l.bookedOn), asc(l.createdAt), asc(l.id)).limit(size).offset((page - 1) * size);
  const openRows = rows.filter((r) => r.status === "open");
  const ctx = openRows.length ? await loadCtx(statement.business, session, openRows.filter((r) => r.amountCents < 0).map((r) => -r.amountCents)) : null;
  const labels = await targetLabels(rows);
  const lines: LineView[] = rows.map((r) => {
    const m = toMatchLine(r);
    const suggestions = ctx && r.status === "open" ? (r.amountCents > 0 ? suggestForIncoming(m, ctx.invoices, ctx.orders) : suggestExpenseLinks(m, ctx.expenses)) : [];
    const category = ctx && r.status === "open" && r.amountCents < 0 ? suggestCategory(m, ctx.past, ctx.categoryKeys) : null;
    const target = labels.get("i" + r.invoiceId) ?? labels.get("o" + r.orderId) ?? labels.get("e" + r.expenseId) ?? null;
    return { ...r, suggestions, category, target };
  });
  return { statement, lines, total: n, page, pages };
}

// ------------------------------------------------------------------ line operations

type Loaded = { line: BankLine; statement: BankStatement };
async function loadLine(session: Pick<Session, "businesses">, id: string): Promise<Loaded> {
  if (!isId(id)) throw new NotFound("Строка выписки не найдена.");
  const [line] = await db().select().from(T.bankLines).where(eq(T.bankLines.id, id));
  if (!line) throw new NotFound("Строка выписки не найдена.");
  const [statement] = await db().select().from(T.bankStatements).where(eq(T.bankStatements.id, line.statementId));
  assertBusiness(session, statement.business);
  return { line, statement };
}

/** open → matched atomically. Returns the claimed row, or null when somebody got there first. */
async function claim(id: string, userId: string | null, set: Partial<Pick<BankLine, "invoiceId" | "orderId" | "expenseId">>): Promise<BankLine | null> {
  try {
    const [row] = await db().update(T.bankLines).set({ status: "matched", matchedBy: userId, matchedAt: new Date(), ...set }).where(and(eq(T.bankLines.id, id), eq(T.bankLines.status, "open"))).returning();
    return row ?? null;
  } catch (e) {
    const code = (e as { code?: string; cause?: { code?: string } })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
    if (code === "23505") throw new UserError("Этот расход уже связан с другой строкой выписки.", 409);
    throw e;
  }
}
const release = (id: string) => db().update(T.bankLines).set({ status: "open", matchedBy: null, matchedAt: null, invoiceId: null, orderId: null, expenseId: null })
  .where(and(eq(T.bankLines.id, id), isNull(T.bankLines.paymentId), eq(T.bankLines.status, "matched"))).then(() => undefined);

export type ApplyResult = { lineId: string; paymentId: string | null; duplicate: boolean; kind: "invoice" | "order"; targetId: string };

/** Apply an incoming line to an invoice / an order as a payment. `requireExact` (bulk mode) re-checks that the match is still «точное». */
export async function applyLine(session: Session, lineId: string, target: { type: "invoice" | "order"; id: string }, opts: { requireExact?: boolean } = {}): Promise<ApplyResult> {
  const { line, statement } = await loadLine(session, lineId);
  if (!isId(target.id)) throw new NotFound("Счёт или заказ не найден.");
  if (line.amountCents <= 0) throw new UserError("Это исходящая операция: к счёту её не применить. Создайте расход или отметьте «не относится к бизнесу».", 409);
  if (line.currency !== "EUR") throw new UserError(`Валюта операции ${line.currency}: автоматическое сопоставление работает только в евро.`, 409);
  return serial(`${target.type}:${target.id}`, async () => {
    const fresh = (await db().select().from(T.bankLines).where(eq(T.bankLines.id, lineId)))[0];
    if (fresh.status === "matched" && fresh.paymentId) {
      if ((fresh.invoiceId ?? fresh.orderId) === target.id) return { lineId, paymentId: fresh.paymentId, duplicate: true, kind: target.type, targetId: target.id };
      throw new UserError("Эта строка уже применена к другой оплате.", 409);
    }
    if (fresh.status === "ignored") throw new UserError("Строка помечена «не относится к бизнесу»: сначала верните её в работу.", 409);
    const resume = fresh.status === "matched" && !fresh.paymentId; // an earlier attempt claimed the line and stopped before the payment
    if (resume && (fresh.invoiceId ?? fresh.orderId) !== target.id) throw new UserError("Строка уже занята другой операцией. Обновите страницу.", 409);
    const key = clientKeyOf(line);
    const note = `Банк: ${[line.counterparty, line.purpose].filter(Boolean).join(" · ")}`.slice(0, 280);
    const actor = { id: session.userId, name: session.name };
    const paidAt = noonRiga(line.bookedOn);
    if (target.type === "invoice") {
      const [inv] = await db().select().from(T.invoices).where(eq(T.invoices.id, target.id));
      if (!inv) throw new NotFound("Счёт не найден.");
      assertBusiness(session, inv.business);
      if (statement.business && statement.business !== inv.business) throw new UserError("Выписка относится к другому бизнесу, чем счёт.", 409);
      if (inv.kind !== "invoice" || !inv.number || (inv.status !== "issued" && inv.status !== "partial")) throw new UserError(inv.status === "paid" ? "Счёт уже оплачен полностью." : "Оплату можно применить только к выставленному неоплаченному счёту.", 409);
      const remaining = inv.totalCents - inv.paidCents;
      if (!resume && line.amountCents > remaining) throw new UserError(`Сумма операции ${eur(line.amountCents)} больше остатка по счёту ${eur(remaining)}. Если это переплата, отметьте оплату вручную в счёте.`, 409);
      if (opts.requireExact) {
        const [c] = await db().select({ name: T.contacts.name }).from(T.contacts).where(eq(T.contacts.id, inv.contactId));
        const s = suggestForIncoming(toMatchLine(line), [{ id: inv.id, number: inv.number, business: inv.business, orderId: inv.orderId, totalCents: inv.totalCents, paidCents: inv.paidCents, buyerName: inv.buyer?.name ?? "", contactName: c?.name ?? "" }], []);
        if (!s[0]?.exact) throw new UserError("Совпадение перестало быть точным (изменился остаток счёта или номер не найден).", 409);
      }
      if (!resume && !(await claim(lineId, session.userId, { invoiceId: inv.id, orderId: inv.orderId }))) throw new UserError("Эта строка уже применена.", 409);
      try {
        const r = await markInvoicePaid(inv.id, { amountCents: line.amountCents, method: "transfer", paidAt, note, clientKey: key }, actor);
        await finishApply(session, line, r.payment.id, { invoiceId: inv.id, orderId: inv.orderId }, r.duplicate);
        return { lineId, paymentId: r.payment.id, duplicate: false, kind: "invoice" as const, targetId: inv.id };
      } catch (e) { if (!resume) await release(lineId); throw e; }
    }
    const [ord] = await db().select().from(T.orders).where(eq(T.orders.id, target.id));
    if (!ord) throw new NotFound("Заказ не найден.");
    assertBusiness(session, "homestory");
    if (statement.business === "polar") throw new UserError("Выписка Polar не применяется к заказам HomeStory.", 409);
    if (ord.stage === "cancelled") throw new UserError("Заказ отменён.", 409);
    const total = toCents(ord.total), paid = toCents(ord.paid), remaining = total - paid;
    if (remaining <= 0) throw new UserError("Заказ уже оплачен полностью.", 409);
    if (!resume && line.amountCents > remaining) throw new UserError(`Сумма операции ${eur(line.amountCents)} больше остатка по заказу ${eur(remaining)}.`, 409);
    if (opts.requireExact) throw new UserError("К заказам точное совпадение не применяется автоматически.", 409);
    if (!resume && !(await claim(lineId, session.userId, { orderId: ord.id }))) throw new UserError("Эта строка уже применена.", 409);
    try {
      const r = await recordPayment({ contactId: ord.contactId, orderId: ord.id, amountCents: line.amountCents, method: "transfer", kind: paid === 0 && line.amountCents < total ? "prepay" : "payment", paidAt, note, clientKey: key, actor });
      await finishApply(session, line, r.payment.id, { orderId: ord.id }, r.duplicate);
      return { lineId, paymentId: r.payment.id, duplicate: false, kind: "order" as const, targetId: ord.id };
    } catch (e) { if (!resume) await release(lineId); throw e; }
  });
}

async function finishApply(session: Session, line: BankLine, paymentId: string, ids: { invoiceId?: string | null; orderId?: string | null }, _dup: boolean) {
  await withTx(async (tx) => {
    await tx.update(T.bankLines).set({ paymentId, invoiceId: ids.invoiceId ?? null, orderId: ids.orderId ?? null }).where(eq(T.bankLines.id, line.id));
    await mutate(tx, {
      entityType: "bank_line", entityId: line.id, action: "status", actor: userActor(session.userId),
      changes: { status: ["open", "matched"], amountCents: [null, line.amountCents], paymentId: [null, paymentId], invoiceId: [null, ids.invoiceId ?? null], orderId: [null, ids.orderId ?? null] },
    });
  });
}

export type ExactPlan = { count: number; cents: number; items: { lineId: string; invoiceId: string; number: string; amountCents: number }[] };

/** The lines «Подтвердить все точные» would apply (nothing is changed). */
export async function exactPlan(session: Session, statementId: string): Promise<ExactPlan> {
  const statement = await getStatement(session, statementId);
  const lines = await db().select().from(T.bankLines).where(and(eq(T.bankLines.statementId, statementId), eq(T.bankLines.status, "open"), sql`${T.bankLines.amountCents} > 0`, eq(T.bankLines.currency, "EUR")));
  if (!lines.length) return { count: 0, cents: 0, items: [] };
  const ctx = await loadCtx(statement.business, session, []);
  const items: ExactPlan["items"] = [];
  const used = new Map<string, number>(); // balance already promised to an earlier exact line of this plan
  for (const l of lines.sort((a, b) => a.bookedOn.localeCompare(b.bookedOn))) {
    const s = suggestForIncoming(toMatchLine(l), ctx.invoices, [], 3).find((x) => x.exact);
    if (!s) continue;
    const taken = used.get(s.id) ?? 0;
    if (taken + l.amountCents > s.remainingCents) continue;
    used.set(s.id, taken + l.amountCents);
    items.push({ lineId: l.id, invoiceId: s.id, number: s.label.replace(/^Счёт /, "").split(" · ")[0], amountCents: l.amountCents });
  }
  return { count: items.length, cents: items.reduce((a, x) => a + x.amountCents, 0), items };
}

export type BulkResult = { applied: number; appliedCents: number; skipped: { lineId: string; reason: string }[] };

/** «Подтвердить все точные»: only invoice number + exact balance, line by line, each re-checked at the moment of applying. */
export async function confirmExact(session: Session, statementId: string): Promise<BulkResult> {
  const plan = await exactPlan(session, statementId);
  const out: BulkResult = { applied: 0, appliedCents: 0, skipped: [] };
  for (const it of plan.items) {
    try {
      const r = await applyLine(session, it.lineId, { type: "invoice", id: it.invoiceId }, { requireExact: true });
      if (!r.duplicate) { out.applied++; out.appliedCents += it.amountCents; }
    } catch (e) {
      if (e instanceof UserError || e instanceof NotFound) out.skipped.push({ lineId: it.lineId, reason: e.message });
      else throw e;
    }
  }
  return out;
}

export async function createExpenseFromLine(session: Session, lineId: string, p: { category: string; business?: Business | null }): Promise<{ expenseId: string; status: string; approvalId: string | null }> {
  const { line, statement } = await loadLine(session, lineId);
  if (line.amountCents >= 0) throw new UserError("Расход создаётся только из исходящей операции (списание).", 409);
  if (line.currency !== "EUR") throw new UserError(`Валюта операции ${line.currency}: расход в евро нужно ввести вручную.`, 409);
  if (line.status === "ignored") throw new UserError("Строка помечена «не относится к бизнесу»: сначала верните её в работу.", 409);
  const business = p.business === undefined ? statement.business : p.business;
  assertBusiness(session, business);
  const key = `bank:${line.id}`;
  // a claim that stopped before the expense was written (a crash) is resumed after a minute; saveExpense is idempotent by `bank:<line id>`
  const stuck = line.status === "matched" && !line.expenseId && !line.paymentId && !!line.matchedAt && Date.now() - line.matchedAt.getTime() > 60_000;
  if (line.status === "matched" && !stuck) {
    if (line.expenseId) return { expenseId: line.expenseId, status: "linked", approvalId: null };
    throw new UserError("Строка уже занята. Обновите страницу.", 409);
  }
  if (!stuck && !(await claim(lineId, session.userId, {}))) throw new UserError("Эта строка уже обработана.", 409);
  try {
    const r = await saveExpense(session, { spentOn: line.bookedOn, amountCents: -line.amountCents, supplier: line.counterparty.slice(0, 120), category: p.category, business, method: "transfer", note: `Банк: ${line.purpose}`.slice(0, 300), clientKey: key });
    await withTx(async (tx) => {
      await tx.update(T.bankLines).set({ expenseId: r.expense.id }).where(eq(T.bankLines.id, lineId));
      await mutate(tx, { entityType: "bank_line", entityId: lineId, action: "status", actor: userActor(session.userId), changes: { status: ["open", "matched"], amountCents: [null, line.amountCents], expenseId: [null, r.expense.id], category: [null, p.category] } });
    });
    return { expenseId: r.expense.id, status: r.expense.status, approvalId: r.approvalId };
  } catch (e) { if (!stuck) await release(lineId); throw e; }
}

export async function linkExpenseToLine(session: Session, lineId: string, expenseId: string): Promise<void> {
  const { line } = await loadLine(session, lineId);
  if (!isId(expenseId)) throw new NotFound("Расход не найден.");
  if (line.amountCents >= 0) throw new UserError("Расход связывается только с исходящей операцией.", 409);
  const [e] = await db().select().from(T.expenses).where(eq(T.expenses.id, expenseId));
  if (!e) throw new NotFound("Расход не найден.");
  assertBusiness(session, e.business);
  if (e.status !== "confirmed" && e.status !== "needs_approval") throw new UserError("Связать можно только записанный расход (не черновик и не аннулированный).", 409);
  if (e.amountCents !== -line.amountCents) throw new UserError(`Сумма расхода ${eur(e.amountCents)} не совпадает с операцией ${eur(-line.amountCents)}.`, 409);
  if (!(await claim(lineId, session.userId, { expenseId }))) throw new UserError("Эта строка уже обработана.", 409);
  await withTx(async (tx) => {
    await mutate(tx, { entityType: "bank_line", entityId: lineId, action: "status", actor: userActor(session.userId), changes: { status: ["open", "matched"], amountCents: [null, line.amountCents], expenseId: [null, expenseId] } });
  });
}

export async function ignoreLine(session: Session, lineId: string, reason?: string): Promise<void> {
  const { line } = await loadLine(session, lineId);
  const why = (reason ?? "").trim().slice(0, 200) || "Не относится к бизнесу";
  const [u] = await db().update(T.bankLines).set({ status: "ignored", ignoredReason: why, matchedBy: session.userId, matchedAt: new Date() }).where(and(eq(T.bankLines.id, lineId), eq(T.bankLines.status, "open"))).returning({ id: T.bankLines.id });
  if (!u) throw new UserError(line.status === "ignored" ? "Строка уже помечена." : "Строка уже сопоставлена: её нельзя пометить.", 409);
  await withTx(async (tx) => { await mutate(tx, { entityType: "bank_line", entityId: lineId, action: "status", actor: userActor(session.userId), changes: { status: ["open", "ignored"], reason: [null, why] } }); });
}

export async function reopenLine(session: Session, lineId: string): Promise<void> {
  await loadLine(session, lineId);
  const [u] = await db().update(T.bankLines).set({ status: "open", ignoredReason: null, matchedBy: null, matchedAt: null }).where(and(eq(T.bankLines.id, lineId), eq(T.bankLines.status, "ignored"))).returning({ id: T.bankLines.id });
  if (!u) throw new UserError("Вернуть в работу можно только строку, помеченную «не относится к бизнесу».", 409);
  await withTx(async (tx) => { await mutate(tx, { entityType: "bank_line", entityId: lineId, action: "status", actor: userActor(session.userId), changes: { status: ["ignored", "open"] } }); });
}

/** Delete an uploaded statement (e.g. loaded with a wrong column mapping) — only while none of its lines is applied. */
export async function deleteStatement(session: Session, id: string): Promise<void> {
  const st = await getStatement(session, id);
  await withTx(async (tx) => {
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(T.bankLines).where(and(eq(T.bankLines.statementId, id), eq(T.bankLines.status, "matched")));
    if (n > 0) throw new UserError(`В выписке уже сопоставлено строк: ${n}. Удалить её нельзя, пока есть применённые платежи и расходы.`, 409);
    await tx.delete(T.bankLines).where(eq(T.bankLines.statementId, id));
    await tx.delete(T.bankStatements).where(eq(T.bankStatements.id, id));
    await mutate(tx, { entityType: "bank_statement", entityId: id, action: "delete", actor: userActor(session.userId), changes: { lines: [st.total, null], period: [`${st.periodFrom}..${st.periodTo}`, null] } });
  });
}

// ------------------------------------------------------------------ manual search + discrepancies

export async function searchTargets(session: Session, q: string, business: Business | null): Promise<Suggestion[]> {
  const term = q.trim().replace(/[%_\\]/g, "").slice(0, 60);
  if (term.length < 2) return [];
  const like = `%${term}%`;
  const bizOk = (business ? [business] : session.businesses).filter((b) => session.businesses.includes(b));
  if (!bizOk.length) return [];
  const i = T.invoices, c = T.contacts;
  const inv = await db().select({ id: i.id, number: i.number, total: i.totalCents, paid: i.paidCents, buyer: i.buyer, name: c.name }).from(i).innerJoin(c, eq(c.id, i.contactId))
    .where(and(eq(i.kind, "invoice"), inArray(i.status, ["issued", "partial"]), inArray(i.business, bizOk), sql`(${i.number} ilike ${like} or ${i.buyer}->>'name' ilike ${like} or ${c.name} ilike ${like})`)).orderBy(desc(i.createdAt)).limit(10);
  const out: Suggestion[] = inv.map((r) => ({ type: "invoice" as const, id: r.id, label: `Счёт ${r.number} · ${r.buyer?.name || r.name}`, confidence: "low" as const, score: 0, reasons: [], remainingCents: r.total - r.paid, applicable: true, exact: false }));
  if (bizOk.includes("homestory")) {
    const o = T.orders;
    const num = /^\d{1,9}$/.test(term) ? Number(term) : null;
    const ords = await db().select({ id: o.id, number: o.number, total: o.total, paid: o.paid, name: c.name }).from(o).innerJoin(c, eq(c.id, o.contactId))
      .where(and(ne(o.stage, "cancelled"), sql`${o.total} > ${o.paid}`, num !== null ? sql`(${o.number} = ${num} or ${c.name} ilike ${like})` : sql`${c.name} ilike ${like}`)).orderBy(desc(o.createdAt)).limit(8);
    for (const r of ords) out.push({ type: "order", id: r.id, label: `Заказ №${r.number} · ${r.name}`, confidence: "low", score: 0, reasons: [], remainingCents: toCents(r.total) - toCents(r.paid), applicable: true, exact: false });
  }
  return out;
}

export type Discrepancies = {
  openIncoming: { count: number; cents: number }; openOutgoing: { count: number; cents: number }; foreignOpen: number;
  /** Transfer payments of invoices (typed by hand) inside the covered period that no statement line explains. */
  manualPaymentsNoLine: { count: number; cents: number }; expensesNoLine: { count: number; cents: number };
  periodFrom: string | null; periodTo: string | null;
};

export async function discrepancies(session: Pick<Session, "businesses">, biz?: Business): Promise<Discrepancies> {
  const empty = { count: 0, cents: 0 };
  if (!session.businesses.length) return { openIncoming: empty, openOutgoing: empty, foreignOpen: 0, manualPaymentsNoLine: empty, expensesNoLine: empty, periodFrom: null, periodTo: null };
  const s = T.bankStatements, l = T.bankLines;
  const [a] = await db().select({
    inN: sql<number>`count(*) filter (where ${l.status} = 'open' and ${l.amountCents} > 0 and ${l.currency} = 'EUR')::int`,
    inC: sql<number>`coalesce(sum(${l.amountCents}) filter (where ${l.status} = 'open' and ${l.amountCents} > 0 and ${l.currency} = 'EUR'), 0)::int`,
    outN: sql<number>`count(*) filter (where ${l.status} = 'open' and ${l.amountCents} < 0 and ${l.currency} = 'EUR')::int`,
    outC: sql<number>`coalesce(-sum(${l.amountCents}) filter (where ${l.status} = 'open' and ${l.amountCents} < 0 and ${l.currency} = 'EUR'), 0)::int`,
    foreign: sql<number>`count(*) filter (where ${l.status} = 'open' and ${l.currency} <> 'EUR')::int`,
  }).from(l).innerJoin(s, eq(s.id, l.statementId)).where(visible(session, biz));
  const [per] = await db().select({ from: sql<string | null>`min(${s.periodFrom})`, to: sql<string | null>`max(${s.periodTo})` }).from(s).where(visible(session, biz));
  let manual = empty, exp = empty;
  if (per?.from && per?.to) {
    const bizList = biz ? [biz] : session.businesses;
    const p = T.payments;
    const [m] = await db().select({ n: sql<number>`count(*)::int`, c: sql<string>`coalesce(sum(${p.amount}), 0)` }).from(p)
      .where(and(isNotNull(p.invoiceId), eq(p.method, "transfer"), isNull(p.voidedAt), eq(p.kind, "payment"), inArray(p.business, bizList),
        gte(p.paidAt, parseRigaLocal(`${per.from}T00:00`)), lte(p.paidAt, parseRigaLocal(`${per.to}T23:59`)), sql`not exists (select 1 from bank_lines bl where bl.payment_id = ${p.id})`));
    manual = { count: m.n, cents: toCents(m.c) };
    const e = T.expenses;
    const [x] = await db().select({ n: sql<number>`count(*)::int`, c: sql<number>`coalesce(sum(${e.amountCents}), 0)::int` }).from(e)
      .where(and(eq(e.status, "confirmed"), eq(e.method, "transfer"), gte(e.spentOn, per.from), lte(e.spentOn, per.to), sql`(${e.business} is null or ${e.business} in (${sql.join(bizList.map((b) => sql`${b}`), sql`, `)}))`,
        sql`not exists (select 1 from bank_lines bl where bl.expense_id = ${e.id})`));
    exp = { count: x.n, cents: x.c };
  }
  return { openIncoming: { count: a?.inN ?? 0, cents: a?.inC ?? 0 }, openOutgoing: { count: a?.outN ?? 0, cents: a?.outC ?? 0 }, foreignOpen: a?.foreign ?? 0, manualPaymentsNoLine: manual, expensesNoLine: exp, periodFrom: per?.from ?? null, periodTo: per?.to ?? null };
}
