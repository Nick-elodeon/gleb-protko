/**
 * Invoices (wave 5C): draft → issued → partial/paid, void = a credit note (storno), never a delete after issue.
 *
 * - A number is assigned at ISSUE time in the issuing transaction: `invoice_counters` row `for update` (series + Riga year),
 *   `last + 1`, unique index on (series, year, seq). Parallel issues wait for each other, a rollback rolls the counter back:
 *   no gaps, no duplicates (a draft never takes a number).
 * - Sums and VAT come from `./totals` (cents, same functions as the quote). VAT mode/rate are frozen from the quote when the
 *   invoice is made from one, otherwise from settings `money.vat`.
 * - Paid sum and status follow the payment journal (`./sync`, called by recordPayment).
 * Rights are checked by the callers (routes / actions): `finance.write` for changes, `finance.read` for views.
 */
import { and, asc, desc, eq, gte, lt, ne, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Invoice, InvoiceLine, InvoiceParty, InvoiceVat } from "../db/schema";
import { NotFound, UserError } from "../crm/errors";
import { getSetting } from "../settings";
import { emit, mutate, withTx, type Actor, type Tx } from "../mutate";
import { fmtMoney, toCents } from "../money";
import { addRigaDays, ymd } from "../time";
import { linesFromItems } from "../pricing";
import { PAYMENT_METHODS, recordPayment, type PaymentMethod } from "../crm/payments";
import { cleanSeries, formatInvoiceNumber, invoiceTotals, negateTotals, type LineInput } from "./totals";
import { sellerDetails } from "./seller";
import { assertPeriodOpen } from "../reports/freeze";
import type { Lang } from "./texts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

export type InvoiceFull = { invoice: Invoice; lines: InvoiceLine[] };

export type DraftInput = {
  business: Business;
  contactId: string;
  orderId?: string | null;
  quoteId?: string | null;
  lines: LineInput[];
  discountPercent?: number;
  discountLabel?: string;
  language?: Lang;
  note?: string;
  vat?: InvoiceVat;
  dueDate?: string | null;
  buyer?: Partial<InvoiceParty>;
};

// ------------------------------------------------------------------ helpers

export function normalizeInvoiceLines(lines: LineInput[]): LineInput[] {
  const out: LineInput[] = [];
  for (const l of lines) {
    const title = String(l.title ?? "").trim();
    if (!title && !l.priceCents) continue;
    if (!title) throw new UserError("У позиции нет названия.", 422);
    if (!Number.isFinite(l.qty) || l.qty <= 0 || l.qty > 100_000) throw new UserError(`Позиция «${title}»: количество должно быть больше нуля.`, 422);
    if (!Number.isInteger(l.priceCents) || l.priceCents < 0 || l.priceCents > 1_000_000_000) throw new UserError(`Позиция «${title}»: цена должна быть от 0 до 10 000 000 €.`, 422);
    out.push({ title: title.slice(0, 200), qty: Math.round(l.qty * 1000) / 1000, unit: String(l.unit ?? "").trim().slice(0, 20) || "шт", priceCents: l.priceCents });
  }
  return out;
}

function checkPercent(p: number | undefined) {
  if (p != null && (!Number.isFinite(p) || p < 0 || p > 100)) throw new UserError("Скидка должна быть от 0 до 100 %.", 422);
}

async function loadFull(exec: Pick<Tx, "select">, id: string, lock = false): Promise<InvoiceFull> {
  if (!isUuid(id)) throw new NotFound("Счёт не найден.");
  const q = exec.select().from(schema.invoices).where(eq(schema.invoices.id, id));
  const [invoice] = lock ? await q.for("update") : await q;
  if (!invoice) throw new NotFound("Счёт не найден.");
  const lines = await exec.select().from(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, id)).orderBy(asc(schema.invoiceLines.position));
  return { invoice, lines };
}
export const getInvoice = (id: string) => loadFull(db(), id);

async function writeLines(tx: Tx, invoiceId: string, lines: LineInput[], totals: ReturnType<typeof invoiceTotals>, sign: 1 | -1 = 1) {
  await tx.delete(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, invoiceId));
  if (!lines.length) return;
  await tx.insert(schema.invoiceLines).values(lines.map((l, i) => ({
    invoiceId, position: i, title: l.title, qty: String(l.qty), unit: l.unit ?? "шт", priceCents: sign * l.priceCents, totalCents: totals.lines[i],
  })));
}

const buyerOf = (c: typeof schema.contacts.$inferSelect, over: Partial<InvoiceParty> = {}): InvoiceParty => ({
  name: (over.name ?? c.name ?? "").trim() || c.phone || c.email || "Клиент",
  regNo: over.regNo?.trim() || undefined, vatNo: over.vatNo?.trim() || undefined,
  address: (over.address ?? c.address ?? "").trim() || undefined, phone: c.phone ?? undefined, email: c.email ?? undefined,
});

async function currentVat(): Promise<InvoiceVat> {
  const v = await getSetting("money.vat");
  return { mode: v.mode, rate: v.rate };
}

// ------------------------------------------------------------------ create

export async function createDraft(input: DraftInput, actor: Actor, tx?: Tx): Promise<InvoiceFull> {
  checkPercent(input.discountPercent);
  const vat = input.vat ?? (await currentVat()); // before the transaction: a pooled read inside parallel transactions can deadlock the pool
  const run = async (t: Tx): Promise<InvoiceFull> => {
    const [c] = await t.select().from(schema.contacts).where(eq(schema.contacts.id, input.contactId));
    if (!c) throw new UserError("Клиент не найден.", 422);
    const lines = normalizeInvoiceLines(input.lines);
    const totals = invoiceTotals({ lines, discountPercent: input.discountPercent, vat });
    const [row] = await t.insert(schema.invoices).values({
      business: input.business, contactId: c.id, orderId: input.orderId ?? null, quoteId: input.quoteId ?? null,
      language: input.language ?? c.language, vat, discountPercent: String(input.discountPercent ?? 0), discountLabel: (input.discountLabel ?? "").slice(0, 80),
      buyer: buyerOf(c, input.buyer), note: (input.note ?? "").slice(0, 2000), dueDate: input.dueDate ?? null,
      subtotalCents: totals.subtotal, discountCents: totals.discount, netCents: totals.net, vatCents: totals.vat, totalCents: totals.total,
      createdBy: actor.kind === "user" ? actor.id ?? null : null,
    }).returning();
    await writeLines(t, row.id, lines, totals);
    await mutate(t, { entityType: "invoice", entityId: row.id, action: "create", actor, changes: { status: [null, "draft"], totalCents: [null, totals.total] } });
    return loadFull(t, row.id);
  };
  return tx ? run(tx) : withTx(run);
}

/** One live (not void) invoice per quote / order: a second click returns the first. */
async function existingFor(tx: Tx, where: SQL): Promise<InvoiceFull | null> {
  const [ex] = await tx.select({ id: schema.invoices.id }).from(schema.invoices)
    .where(and(where, eq(schema.invoices.kind, "invoice"), ne(schema.invoices.status, "void"))).orderBy(desc(schema.invoices.createdAt)).limit(1);
  return ex ? loadFull(tx, ex.id) : null;
}

export async function createFromQuote(quoteId: string, actor: Actor): Promise<InvoiceFull & { created: boolean }> {
  if (!isUuid(quoteId)) throw new NotFound("КП не найдено.");
  const vat0 = await currentVat(); // read before the transaction (a pooled read inside it can wait for a free connection)
  return withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"invoice:quote:" + quoteId}))`);
    const [q] = await tx.select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
    if (!q) throw new NotFound("КП не найдено.");
    if (q.status === "draft" || q.status === "declined") throw new UserError("Счёт выставляется по отправленному или принятому КП: черновик и отклонённое КП не подходят.", 409);
    const ex = await existingFor(tx, eq(schema.invoices.quoteId, quoteId));
    if (ex) return { ...ex, created: false };
    let contactId: string | null = null;
    if (q.orderId) contactId = (await tx.select({ c: schema.orders.contactId }).from(schema.orders).where(eq(schema.orders.id, q.orderId)))[0]?.c ?? null;
    if (!contactId && q.dealId) contactId = (await tx.select({ c: schema.deals.contactId }).from(schema.deals).where(eq(schema.deals.id, q.dealId)))[0]?.c ?? null;
    if (!contactId) throw new UserError("У КП нет клиента: привяжите его к заказу или сделке.", 422);
    const lines = q.lines.map((l) => ({ title: l.title, qty: l.qty, unit: l.unit, priceCents: toCents(l.price) }));
    // The quote's frozen VAT snapshot (sent quotes carry it) — the invoice repeats exactly what the client agreed to.
    const vat = q.vat ? { mode: q.vat.mode, rate: q.vat.rate } : vat0;
    const full = await createDraft({
      business: "homestory", contactId, orderId: q.orderId, quoteId: q.id, lines, discountPercent: Number(q.discountPercent), discountLabel: q.discountLabel,
      language: q.language, vat, note: `По КП №${q.number}`,
    }, actor, tx);
    return { ...full, created: true };
  });
}

export async function createFromOrder(orderId: string, actor: Actor): Promise<InvoiceFull & { created: boolean }> {
  if (!isUuid(orderId)) throw new NotFound("Заказ не найден.");
  const quote = await (async () => {
    const qs = await db().select().from(schema.quotes).where(eq(schema.quotes.orderId, orderId)).orderBy(desc(schema.quotes.version));
    return qs.find((q) => q.status === "accepted") ?? qs.find((q) => q.status === "sent") ?? null;
  })();
  if (quote) return createFromQuote(quote.id, actor);
  const vat0 = await currentVat();
  return withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"invoice:order:" + orderId}))`);
    const [o] = await tx.select().from(schema.orders).where(eq(schema.orders.id, orderId));
    if (!o) throw new NotFound("Заказ не найден.");
    const ex = await existingFor(tx, eq(schema.invoices.orderId, orderId));
    if (ex) return { ...ex, created: false };
    const lines = linesFromItems(o.items).map((l) => ({ title: l.title, qty: l.qty, unit: l.unit, priceCents: toCents(l.price) })).filter((l) => l.priceCents > 0);
    if (!lines.length) {
      // No priced items and no quote: a single line with the order total, if it is known.
      const total = toCents(o.total);
      if (total <= 0) throw new UserError("В заказе нет цен и нет КП: сначала подготовьте КП или внесите цены позиций.", 422);
      lines.push({ title: `Заказ №${o.number}`, qty: 1, unit: "услуга", priceCents: total });
    }
    const full = await createDraft({ business: "homestory", contactId: o.contactId, orderId: o.id, lines, vat: vat0, note: `По заказу №${o.number}` }, actor, tx);
    return { ...full, created: true };
  });
}

// ------------------------------------------------------------------ edit draft

export type DraftPatch = Partial<Pick<DraftInput, "lines" | "discountPercent" | "discountLabel" | "language" | "note" | "dueDate" | "buyer">>;

export async function updateDraft(id: string, patch: DraftPatch, actor: Actor): Promise<InvoiceFull> {
  checkPercent(patch.discountPercent);
  return withTx(async (tx) => {
    const { invoice: cur, lines: curLines } = await loadFull(tx, id, true);
    if (cur.status !== "draft") throw new UserError("Счёт уже выставлен и заморожен. Чтобы исправить, аннулируйте его (сторно) и выставьте новый.", 409);
    const lines = patch.lines ? normalizeInvoiceLines(patch.lines) : curLines.map((l) => ({ title: l.title, qty: Number(l.qty), unit: l.unit, priceCents: l.priceCents }));
    const discountPercent = patch.discountPercent ?? Number(cur.discountPercent);
    const totals = invoiceTotals({ lines, discountPercent, vat: cur.vat });
    const buyer: InvoiceParty = { ...cur.buyer, ...(patch.buyer ?? {}) };
    if (!buyer.name.trim()) throw new UserError("Укажите плательщика.", 422);
    const set = {
      discountPercent: String(discountPercent), discountLabel: (patch.discountLabel ?? cur.discountLabel).slice(0, 80), language: patch.language ?? cur.language,
      note: (patch.note ?? cur.note).slice(0, 2000), dueDate: patch.dueDate === undefined ? cur.dueDate : patch.dueDate, buyer,
      subtotalCents: totals.subtotal, discountCents: totals.discount, netCents: totals.net, vatCents: totals.vat, totalCents: totals.total, updatedAt: new Date(),
    };
    await tx.update(schema.invoices).set(set).where(eq(schema.invoices.id, id));
    if (patch.lines) await writeLines(tx, id, lines, totals);
    await mutate(tx, {
      entityType: "invoice", entityId: id, actor,
      changes: Object.fromEntries(Object.entries({
        totalCents: [cur.totalCents, totals.total], discountPercent: [cur.discountPercent, set.discountPercent], language: [cur.language, set.language],
        note: [cur.note, set.note], dueDate: [cur.dueDate, set.dueDate], lines: patch.lines ? [curLines.length, lines.length] : [0, 0],
      }).filter(([, v]) => JSON.stringify((v as unknown[])[0]) !== JSON.stringify((v as unknown[])[1]))) as Record<string, [unknown, unknown]>,
    });
    return loadFull(tx, id);
  });
}

/** A draft has no number and may be deleted; an issued invoice never (void it). */
export async function deleteDraft(id: string, actor: Actor): Promise<void> {
  await withTx(async (tx) => {
    const { invoice } = await loadFull(tx, id, true);
    if (invoice.status !== "draft") throw new UserError("Выставленный счёт не удаляется: его аннулируют (сторно).", 409);
    await tx.delete(schema.invoiceLines).where(eq(schema.invoiceLines.invoiceId, id));
    await tx.delete(schema.invoices).where(eq(schema.invoices.id, id));
    await mutate(tx, { entityType: "invoice", entityId: id, action: "delete", actor, changes: { status: ["draft", null] } });
  });
}

// ------------------------------------------------------------------ issue (the number)

/** Next number of a series in the transaction: the counter row is locked until the commit. */
export async function takeNumber(tx: Tx, series: string, year: number): Promise<{ seq: number; number: string }> {
  await tx.insert(schema.invoiceCounters).values({ series, year, last: 0 }).onConflictDoNothing();
  const [c] = await tx.select().from(schema.invoiceCounters)
    .where(and(eq(schema.invoiceCounters.series, series), eq(schema.invoiceCounters.year, year))).for("update");
  const seq = c.last + 1;
  await tx.update(schema.invoiceCounters).set({ last: seq }).where(and(eq(schema.invoiceCounters.series, series), eq(schema.invoiceCounters.year, year)));
  return { seq, number: formatInvoiceNumber(series, year, seq) };
}

async function seriesFor(business: Business): Promise<string> {
  const s = await getSetting("money.invoice");
  return business === "polar" ? cleanSeries(s.seriesPolar, "PR") : cleanSeries(s.seriesHomestory, "HS");
}

/** «Выставить»: draft → issued with the next number. A second call on an issued invoice returns it unchanged. */
export async function issueInvoice(id: string, actor: Actor, now = new Date()): Promise<{ full: InvoiceFull; already: boolean; warning: string | null }> {
  // Everything that needs a pooled connection is read BEFORE the transaction: inside it parallel issues wait for the counter row
  // while holding their connections, and a read from the pool would then wait for a free one (pool deadlock).
  const [cfg, sd, biz] = await Promise.all([getSetting("money.invoice"), sellerDetails(), db().select({ business: schema.invoices.business }).from(schema.invoices).where(eq(schema.invoices.id, id))]);
  if (!biz[0]) throw new NotFound("Счёт не найден.");
  const series = await seriesFor(biz[0].business);
  return withTx(async (tx) => {
    const cur = await loadFull(tx, id, true);
    if (cur.invoice.status !== "draft") return { full: cur, already: true, warning: sd.warning };
    if (!cur.lines.length || cur.invoice.totalCents <= 0) throw new UserError("Добавьте в счёт хотя бы одну позицию с ценой больше нуля.", 422);
    const today = ymd(now);
    await assertPeriodOpen(tx, today, "счёт с такой датой");
    const year = Number(today.slice(0, 4));
    const { seq, number } = await takeNumber(tx, series, year);
    const due = cur.invoice.dueDate ?? ymd(addRigaDays(now, Math.max(0, cfg.dueDays)));
    await tx.update(schema.invoices).set({
      status: "issued", number, series, year, seq, issueDate: today, dueDate: due, seller: sd.seller, issuedAt: now, updatedAt: now,
    }).where(eq(schema.invoices.id, id));
    await mutate(tx, {
      entityType: "invoice", entityId: id, action: "status", actor,
      changes: { status: ["draft", "issued"], number: [null, number], issueDate: [null, today] },
      event: { name: "invoice.issued", data: { invoiceId: id, number, totalCents: cur.invoice.totalCents, kind: "invoice" }, business: cur.invoice.business, dedupeKey: `invoice.issued:${id}` },
    });
    await tx.insert(schema.activities).values({
      contactId: cur.invoice.contactId, business: cur.invoice.business, kind: "invoice", ref: `invoice:${id}`, actor: actor.id ?? "system",
      text: `Выставлен счёт ${number} на ${fmtMoney(cur.invoice.totalCents, { decimals: "always" })}`,
    });
    return { full: await loadFull(tx, id), already: false, warning: sd.warning };
  });
}

// ------------------------------------------------------------------ void = credit note

/**
 * Аннулировать (сторно): the original becomes `void`, a credit note with its own number from the same series is issued
 * with every amount negated. Refused while the invoice has payments (return the money / cancel the payment first).
 */
export async function voidInvoice(id: string, reason: string, actor: Actor, now = new Date()): Promise<{ original: InvoiceFull; credit: InvoiceFull }> {
  const why = reason?.trim();
  if (!why) throw new UserError("Укажите причину аннулирования.", 422);
  return withTx(async (tx) => {
    const cur = await loadFull(tx, id, true);
    const inv = cur.invoice;
    if (inv.kind !== "invoice") throw new UserError("Кредитовый счёт не аннулируется.", 409);
    if (inv.status === "draft") throw new UserError("Черновик не аннулируют, а удаляют: номера у него ещё нет.", 409);
    if (inv.status === "void") {
      const [cr] = await tx.select({ id: schema.invoices.id }).from(schema.invoices).where(and(eq(schema.invoices.reversesId, id), eq(schema.invoices.kind, "credit")));
      return { original: cur, credit: await loadFull(tx, cr.id) };
    }
    if (inv.paidCents > 0) throw new UserError("По счёту есть оплата: сначала оформите возврат или отмените ошибочный платёж.", 409);
    const today = ymd(now);
    // Wave 6B: the original may belong to a closed month; the credit note is dated today, so only the CURRENT month must be open.
    await assertPeriodOpen(tx, today, "сторно с сегодняшней датой");
    const year = Number(today.slice(0, 4));
    const { seq, number } = await takeNumber(tx, inv.number!.split("-")[0], year);
    const totals = negateTotals({ subtotal: inv.subtotalCents, discount: inv.discountCents, net: inv.netCents, vat: inv.vatCents, total: inv.totalCents, lines: cur.lines.map((l) => l.totalCents) });
    const [cr] = await tx.insert(schema.invoices).values({
      business: inv.business, kind: "credit", status: "issued", series: number.split("-")[0], year, seq, number, contactId: inv.contactId, orderId: inv.orderId, quoteId: inv.quoteId,
      reversesId: inv.id, issueDate: today, dueDate: today, language: inv.language, discountPercent: inv.discountPercent, discountLabel: inv.discountLabel, vat: inv.vat,
      seller: inv.seller, buyer: inv.buyer, note: `Сторно счёта ${inv.number}: ${why}`.slice(0, 2000),
      subtotalCents: totals.subtotal, discountCents: totals.discount, netCents: totals.net, vatCents: totals.vat, totalCents: totals.total,
      issuedAt: now, createdBy: actor.kind === "user" ? actor.id ?? null : null,
    }).returning();
    await tx.insert(schema.invoiceLines).values(cur.lines.map((l, i) => ({
      invoiceId: cr.id, position: i, title: l.title, qty: l.qty, unit: l.unit, priceCents: -l.priceCents, totalCents: totals.lines[i],
    })));
    await tx.update(schema.invoices).set({ status: "void", voidedAt: now, voidReason: why.slice(0, 500), updatedAt: now }).where(eq(schema.invoices.id, id));
    // Links to the original stop working: the client sees «link unavailable», not an invoice that no longer stands.
    await tx.update(schema.clientLinks).set({ revokedAt: now }).where(and(eq(schema.clientLinks.refType, "invoice"), eq(schema.clientLinks.refId, id), sql`${schema.clientLinks.revokedAt} is null`));
    await tx.update(schema.paymentLinks).set({ status: "cancelled" }).where(and(eq(schema.paymentLinks.invoiceId, id), eq(schema.paymentLinks.status, "active")));
    await mutate(tx, {
      entityType: "invoice", entityId: id, action: "status", actor, changes: { status: [inv.status, "void"], creditId: [null, cr.id] },
      event: { name: "invoice.voided", data: { invoiceId: id, number: inv.number!, creditId: cr.id }, business: inv.business, dedupeKey: `invoice.voided:${id}` },
    });
    await mutate(tx, {
      entityType: "invoice", entityId: cr.id, action: "create", actor, changes: { number: [null, number], reverses: [null, inv.number], totalCents: [null, totals.total] },
      event: { name: "invoice.issued", data: { invoiceId: cr.id, number, totalCents: totals.total, kind: "credit" }, business: inv.business, dedupeKey: `invoice.issued:${cr.id}` },
    });
    await tx.insert(schema.activities).values({
      contactId: inv.contactId, business: inv.business, kind: "invoice", ref: `invoice:${id}`, actor: actor.id ?? "system",
      text: `Счёт ${inv.number} аннулирован (сторно ${number}): ${why}`,
    });
    return { original: await loadFull(tx, id), credit: await loadFull(tx, cr.id) };
  });
}

// ------------------------------------------------------------------ paid by hand

export type MarkPaidInput = { amountCents?: number; method?: PaymentMethod; paidAt?: Date; note?: string; clientKey?: string };

/** «Отметить оплачено»: a payment in the journal (`recordPayment`), by default for the whole remaining amount. */
export async function markInvoicePaid(id: string, input: MarkPaidInput, actor: { id?: string | null; name?: string }) {
  const { invoice } = await getInvoice(id);
  if (invoice.kind !== "invoice" || !invoice.number || (invoice.status !== "issued" && invoice.status !== "partial")) {
    throw new UserError(invoice.status === "paid" ? "Счёт уже оплачен." : "Оплату можно отметить только у выставленного неоплаченного счёта.", 409);
  }
  const left = invoice.totalCents - invoice.paidCents;
  const amount = input.amountCents ?? left;
  if (!Number.isInteger(amount) || amount <= 0) throw new UserError("Сумма оплаты должна быть больше нуля.", 422);
  if (input.method && !(PAYMENT_METHODS as readonly string[]).includes(input.method)) throw new UserError("Неизвестный способ оплаты.", 422);
  return recordPayment({
    contactId: invoice.contactId, business: invoice.business, orderId: invoice.orderId, invoiceId: invoice.id, amountCents: amount,
    method: input.method ?? "transfer", kind: invoice.paidCents === 0 && amount < left ? "prepay" : "payment", paidAt: input.paidAt,
    note: input.note?.trim() || `Счёт ${invoice.number}`, clientKey: input.clientKey ?? `invoice-paid:${invoice.id}:${invoice.paidCents}:${amount}`, actor,
  });
}

// ------------------------------------------------------------------ lists

export type InvoiceFilter = { business?: Business; status?: string; month?: { from: Date; to: Date }; contactId?: string; q?: string; limit?: number };

export async function listInvoices(f: InvoiceFilter = {}) {
  const i = schema.invoices;
  const conds = [
    f.business ? eq(i.business, f.business) : undefined, f.status ? eq(i.status, f.status as Invoice["status"]) : undefined,
    f.contactId ? eq(i.contactId, f.contactId) : undefined,
    f.month ? and(gte(i.createdAt, f.month.from), lt(i.createdAt, f.month.to)) : undefined,
    f.q ? sql`(${i.number} ilike ${"%" + f.q.replace(/[%_]/g, "") + "%"} or ${i.buyer}->>'name' ilike ${"%" + f.q.replace(/[%_]/g, "") + "%"})` : undefined,
  ];
  return db().select().from(i).where(and(...conds)).orderBy(desc(sql`coalesce(${i.issuedAt}, ${i.createdAt})`)).limit(f.limit ?? 200);
}

export { invoiceTotals };

/** Live (not void) invoices of an order, newest first — for the «Счёт» chip on the order and quote cards. */
export async function invoicesForOrder(orderId: string): Promise<Pick<Invoice, "id" | "number" | "status" | "totalCents" | "quoteId">[]> {
  if (!isUuid(orderId)) return [];
  return db().select({ id: schema.invoices.id, number: schema.invoices.number, status: schema.invoices.status, totalCents: schema.invoices.totalCents, quoteId: schema.invoices.quoteId })
    .from(schema.invoices).where(and(eq(schema.invoices.orderId, orderId), eq(schema.invoices.kind, "invoice"), ne(schema.invoices.status, "void"))).orderBy(desc(schema.invoices.createdAt));
}
