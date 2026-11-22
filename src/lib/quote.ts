/**
 * КП HomeStory (сервер): создание, правка черновика, отправка (заморозка), принятие, новая версия, ссылка.
 * Деньги считаются в центах (lib/money). Цена строки хранится числом в евро (QuoteLine.price), снапшотом из каталога.
 */
import { randomBytes } from "node:crypto";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db, schema } from "./db";
import type { Quote, QuoteLine } from "./db/schema";
import { HttpError } from "./auth";
import { getSetting } from "./settings";
import { centsToDecimal, fmtMoney, quoteTotals, toCents, type Totals } from "./money";
import { addRigaDays, ymd } from "./time";
import { emit } from "./crm/events";
import { withTx, userActor, type Tx } from "./mutate";
import { kickEngine } from "./engine/kick";
import { logActivity } from "./crm/service";
import { linesFromItems } from "./pricing";
import { env } from "./env";

export const QUOTE_STATUS_LABEL: Record<string, string> = { draft: "Черновик", sent: "Отправлено", accepted: "Принято", declined: "Отклонено" };

export const newToken = () => randomBytes(16).toString("base64url"); // 128 бит

export type QuoteDraftInput = {
  lines: QuoteLine[]; discountPercent: number; discountLabel: string; prepayPercent: number; terms: string;
  language: "ru" | "lv" | "en"; validUntil: string | null;
};

/** Проверка и нормализация строк КП: названия, количество > 0, цена >= 0 с двумя знаками. */
export function normalizeLines(lines: QuoteLine[]): QuoteLine[] {
  const out: QuoteLine[] = [];
  for (const l of lines) {
    const title = String(l.title ?? "").trim();
    if (!title && !l.price) continue; // пустая строка (новая, ещё не заполненная)
    if (!title) throw new HttpError(422, "У позиции КП нет названия");
    if (!Number.isFinite(l.qty) || l.qty <= 0 || l.qty > 100000) throw new HttpError(422, `Позиция «${title}»: количество должно быть больше нуля`);
    if (!Number.isFinite(l.price) || l.price < 0 || l.price > 10_000_000) throw new HttpError(422, `Позиция «${title}»: цена должна быть от 0 до 10 000 000 €`);
    out.push({ title: title.slice(0, 200), qty: Math.round(l.qty * 1000) / 1000, unit: String(l.unit ?? "").trim().slice(0, 20) || "шт", price: toCents(l.price) / 100 });
  }
  return out;
}

export async function vatSettings() {
  const v = await getSetting("homestory.vat");
  return { mode: v.mode, rate: v.rate, showLine: v.showLine };
}

/** Итоги КП. Единственное место, где КП превращается в числа (редактор, публичная страница, принятие). */
export async function computeTotals(q: Pick<Quote, "lines" | "discountPercent" | "prepayPercent"> & { vat?: Quote["vat"] }, vat?: Awaited<ReturnType<typeof vatSettings>>): Promise<Totals> {
  // Отправленное КП несёт снапшот режима PVN; черновик считается по текущим настройкам.
  const v = q.vat ?? vat ?? (await vatSettings());
  return quoteTotals({
    lines: q.lines.map((l) => ({ qty: l.qty, price: toCents(l.price) })),
    discountPercent: Number(q.discountPercent), prepayPercent: Number(q.prepayPercent), vat: { mode: v.mode, rate: v.rate },
  });
}

export function quoteUrl(token: string): string {
  return `${env().APP_URL.replace(/\/+$/, "")}/q/${token}`;
}
export const appUrlIsLocal = () => /localhost|127\.0\.0\.1|\[::1\]/.test(env().APP_URL);

async function nextVersion(orderId: string) {
  const [r] = await db().select({ v: sql<number>`coalesce(max(${schema.quotes.version}), 0)::int` }).from(schema.quotes).where(eq(schema.quotes.orderId, orderId));
  return r.v + 1;
}

async function loadOrder(orderId: string) {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o) throw new HttpError(404, "Заказ не найден");
  return o;
}

export async function getQuote(id: string): Promise<Quote> {
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, id));
  if (!q) throw new HttpError(404, "КП не найдено");
  return q;
}

export async function quotesOfOrder(orderId: string) {
  return db().select().from(schema.quotes).where(eq(schema.quotes.orderId, orderId)).orderBy(desc(schema.quotes.version));
}

/** Новое КП для заказа: строки из замера, срок/предоплата/условия из настроек, язык клиента. Номер: <номер заказа>-<версия>. */
export async function createQuote(orderId: string, actor?: { id?: string | null; name?: string }): Promise<Quote> {
  const o = await loadOrder(orderId);
  const existing = await quotesOfOrder(orderId);
  const open = existing.find((q) => q.status === "draft");
  if (open) return open; // повторный клик: не плодим черновики
  // Принятое КП фиксирует сумму заказа: второй черновик в обход «новой версии» не создаём (иначе два принятых КП и подмена total).
  const accepted = existing.find((q) => q.status === "accepted");
  if (accepted) return accepted;
  const [contact] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId));
  const [prepay, validDays, texts] = await Promise.all([getSetting("homestory.prepayPercent"), getSetting("homestory.quoteValidDays"), getSetting("homestory.quoteTexts")]);
  const language = (contact?.language ?? "ru") as "ru" | "lv" | "en";
  const prev = (await quotesOfOrder(orderId))[0];
  for (let attempt = 0; attempt < 3; attempt++) {
    const version = await nextVersion(orderId);
    try {
      const [q] = await db().insert(schema.quotes).values({
        orderId, number: `${o.number}-${version}`, version,
        lines: prev ? prev.lines : linesFromItems(o.items), discountPercent: prev?.discountPercent ?? "0", discountLabel: prev?.discountLabel ?? "",
        prepayPercent: String(prepay), terms: texts[language].terms, language,
        validUntil: ymd(addRigaDays(new Date(), validDays)), status: "draft", token: newToken(), createdBy: actor?.id ?? null,
      }).returning();
      return q;
    } catch (e) { if (attempt === 2) throw e; }
  }
  throw new Error("unreachable");
}

/** Правка черновика. Отправленное КП заморожено: правка только через новую версию. */
export async function updateDraft(id: string, input: QuoteDraftInput): Promise<Quote> {
  const q = await getQuote(id);
  if (q.status !== "draft") throw new HttpError(409, "КП уже отправлено и заморожено. Чтобы изменить цену, создайте новую версию.");
  if (input.discountPercent < 0 || input.discountPercent > 100) throw new HttpError(422, "Скидка должна быть от 0 до 100 %");
  if (input.prepayPercent < 0 || input.prepayPercent > 100) throw new HttpError(422, "Предоплата должна быть от 0 до 100 %");
  const [r] = await db().update(schema.quotes).set({
    lines: normalizeLines(input.lines), discountPercent: String(Math.round(input.discountPercent * 100) / 100), discountLabel: input.discountLabel.trim().slice(0, 80),
    prepayPercent: String(Math.round(input.prepayPercent * 100) / 100), terms: input.terms.slice(0, 4000), language: input.language, validUntil: input.validUntil,
  }).where(and(eq(schema.quotes.id, id), eq(schema.quotes.status, "draft"))).returning();
  if (!r) throw new HttpError(409, "КП уже отправлено и заморожено. Чтобы изменить цену, создайте новую версию.");
  return r;
}

async function activity(q: Quote, text: string, actor?: string) {
  if (!q.orderId) return;
  const o = await loadOrder(q.orderId);
  await logActivity(o.contactId, "quote", text, { business: "homestory", ref: `order:${o.id}`, actor });
}

/** «Отправлено»: замораживает КП и пускает событие quote_sent. Этап заказа не меняется сам. Повтор — без эффекта. */
export async function sendQuote(id: string, actor?: { id?: string | null; name?: string }): Promise<{ quote: Quote; already: boolean }> {
  const q = await getQuote(id);
  if (q.status !== "draft") return { quote: q, already: true };
  const t = await computeTotals(q);
  if (q.lines.length === 0 || t.total <= 0) throw new HttpError(422, "Добавьте в КП хотя бы одну позицию с ценой больше нуля");
  const vat = q.vat ?? (await vatSettings());
  // The status change and `quote.sent` commit together (transactional outbox): the engine never misses a sent quote.
  const r = await withTx(async (tx) => {
    const [row] = await tx.update(schema.quotes).set({ status: "sent", sentAt: new Date(), revokedAt: null, vat })
      .where(and(eq(schema.quotes.id, id), eq(schema.quotes.status, "draft"))).returning();
    if (row) {
      await emit(tx, "quote.sent", {
        data: { quoteId: row.id, version: row.version }, entity: { type: "quote", id: row.id }, business: "homestory",
        actor: userActor(actor?.id), dedupeKey: `quote.sent:${row.id}`,
      });
    }
    return row;
  });
  if (!r) return { quote: await getQuote(id), already: true };
  await kickEngine();
  await activity(r, `КП №${r.number} отправлено клиенту на ${fmtMoney(t.total, { decimals: "always" })}`, actor?.name);
  const o = r.orderId ? await loadOrder(r.orderId) : null;
  await emit("quote_sent", { quoteId: r.id, orderId: r.orderId, dealId: r.dealId, contactId: o?.contactId ?? null, actor: actor?.name });
  if (r.orderId) await (await import("./orders/deal-sync")).syncDealWithOrder(r.orderId, actor?.name);
  return { quote: r, already: false };
}

/** Ошибка с текстом для клиента (публичная страница показывает message как есть). */
export class QuoteConflict extends HttpError { httpStatus = 409; }

/**
 * Клиент согласился: КП принимается, `orders.total` = итог КП, прочие отправленные версии считаются отклонёнными.
 * Одна транзакция (`tx`): публичное «Принять» (4A) пишет принятие, аудит и событие вместе. `by` — имя клиента из публичной формы.
 */
export async function acceptQuoteTx(tx: Tx, id: string, actor?: { id?: string | null; name?: string }, by?: { name: string; event?: boolean }): Promise<{ quote: Quote; totals: Totals; already: boolean }> {
  // Two versions of one order accepted at once (two links, two tabs): lock the order first, so the second waits and gets the
  // clear 409 «уже принято КП …» instead of a deadlock between the two quote rows (500).
  const [pre] = await tx.select({ orderId: schema.quotes.orderId }).from(schema.quotes).where(eq(schema.quotes.id, id));
  if (pre?.orderId) await tx.select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.id, pre.orderId)).for("update");
  const [q] = await tx.select().from(schema.quotes).where(eq(schema.quotes.id, id)).for("update");
  if (!q) throw new HttpError(404, "КП не найдено");
  if (q.status === "declined") throw new QuoteConflict(409, "КП отклонено. Создайте новую версию или откройте актуальное КП.");
  const t = await computeTotals(q);
  if (q.lines.length === 0 || t.total <= 0) throw new HttpError(422, "В КП нет позиций с ценой: принимать нечего");
  if (q.status === "accepted") return { quote: q, totals: t, already: true };
  if (q.orderId) {
    const [other] = await tx.select({ number: schema.quotes.number }).from(schema.quotes)
      .where(and(eq(schema.quotes.orderId, q.orderId), eq(schema.quotes.status, "accepted"), ne(schema.quotes.id, id)));
    if (other) throw new QuoteConflict(409, `По заказу уже принято КП №${other.number}: сумма заказа зафиксирована. Изменение цены согласуйте с владельцем.`);
  }
  const [quote] = await tx.update(schema.quotes).set({ status: "accepted", acceptedAt: new Date(), sentAt: q.sentAt ?? new Date() })
    .where(eq(schema.quotes.id, id)).returning();
  if (quote.orderId) {
    await tx.update(schema.quotes).set({ status: "declined" }).where(and(eq(schema.quotes.orderId, quote.orderId), ne(schema.quotes.id, id), eq(schema.quotes.status, "sent")));
    await tx.update(schema.orders).set({ total: centsToDecimal(t.total) }).where(eq(schema.orders.id, quote.orderId));
    const [o] = await tx.select({ contactId: schema.orders.contactId }).from(schema.orders).where(eq(schema.orders.id, quote.orderId));
    if (o) {
      const who = by ? `клиентом (${by.name}) по ссылке` : "клиентом";
      await tx.insert(schema.activities).values({
        contactId: o.contactId, business: "homestory", kind: "quote", text: `КП №${quote.number} принято ${who}, сумма заказа ${fmtMoney(t.total, { decimals: "always" })}`,
        ref: `order:${quote.orderId}`, actor: actor?.name ?? "system",
      });
    }
  }
  return { quote, totals: t, already: false };
}

/** Клиент согласился (из панели: «Клиент согласился»). */
export async function acceptQuote(id: string, actor?: { id?: string | null; name?: string }): Promise<{ quote: Quote; totals: Totals }> {
  const r = await withTx((tx) => acceptQuoteTx(tx, id, actor));
  if (!r.already && r.quote.orderId) await (await import("./orders/deal-sync")).syncDealWithOrder(r.quote.orderId, actor?.name);
  return { quote: r.quote, totals: r.totals };
}

export async function declineQuote(id: string, actor?: { name?: string }): Promise<Quote> {
  const q = await getQuote(id);
  if (q.status === "accepted") throw new HttpError(409, "КП уже принято. Если клиент передумал, создайте новую версию заказа или свяжитесь с владельцем.");
  if (q.status === "declined") return q;
  const [r] = await db().update(schema.quotes).set({ status: "declined" }).where(eq(schema.quotes.id, id)).returning();
  await activity(r, `КП №${r.number} отклонено`, actor?.name);
  return r;
}

/** Копия отправленного/отклонённого КП как новая версия (1001-2); отправленная прежняя версия получает «Отклонено». */
export async function newVersion(id: string, actor?: { id?: string | null; name?: string }): Promise<Quote> {
  const q = await getQuote(id);
  if (!q.orderId) throw new HttpError(422, "У КП нет заказа");
  if (q.status === "draft") throw new HttpError(409, "Это черновик: его можно править прямо в редакторе.");
  if (q.status === "accepted") throw new HttpError(409, "КП принято, сумма заказа уже зафиксирована. Изменение цены согласуйте с владельцем.");
  const o = await loadOrder(q.orderId);
  const existing = (await quotesOfOrder(q.orderId)).find((x) => x.status === "draft");
  if (existing) return existing;
  const [validDays, texts] = await Promise.all([getSetting("homestory.quoteValidDays"), getSetting("homestory.quoteTexts")]);
  for (let attempt = 0; attempt < 3; attempt++) {
    const version = await nextVersion(q.orderId);
    try {
      const [n] = await db().insert(schema.quotes).values({
        orderId: q.orderId, number: `${o.number}-${version}`, version, lines: q.lines, discountPercent: q.discountPercent, discountLabel: q.discountLabel,
        prepayPercent: q.prepayPercent, terms: q.terms || texts[q.language].terms, language: q.language, validUntil: ymd(addRigaDays(new Date(), validDays)),
        status: "draft", token: newToken(), createdBy: actor?.id ?? null,
      }).returning();
      if (q.status === "sent") await db().update(schema.quotes).set({ status: "declined" }).where(eq(schema.quotes.id, q.id));
      await activity(n, `КП №${q.number} заменено версией №${n.number}`, actor?.name);
      return n;
    } catch (e) { if (attempt === 2) throw e; }
  }
  throw new Error("unreachable");
}

/** Отозвать ссылку (клиент увидит «свяжитесь с нами») или перевыпустить новую. */
export async function revokeLink(id: string): Promise<Quote> {
  await getQuote(id);
  const [r] = await db().update(schema.quotes).set({ revokedAt: new Date() }).where(eq(schema.quotes.id, id)).returning();
  return r;
}
export async function reissueLink(id: string): Promise<Quote> {
  await getQuote(id);
  const [r] = await db().update(schema.quotes).set({ token: newToken(), revokedAt: null }).where(eq(schema.quotes.id, id)).returning();
  return r;
}

/** Срок прошёл (производное от validUntil; в БД не хранится). validUntil — «до конца этого дня» по Риге. */
export function isExpired(q: Pick<Quote, "validUntil">, now = new Date()): boolean {
  return !!q.validUntil && q.validUntil < ymd(now);
}

/** Ссылка живёт до validUntil + N дней (settings), потом страница «свяжитесь с нами». */
export function linkAlive(q: Pick<Quote, "validUntil" | "revokedAt">, graceDays: number, now = new Date()): boolean {
  if (q.revokedAt) return false;
  if (!q.validUntil) return true;
  const end = addRigaDays(new Date(`${q.validUntil}T12:00:00Z`), graceDays);
  return ymd(end) >= ymd(now);
}

/** КП ждёт апрува: публичная ссылка не выдаётся и /q/ отвечает 410, пока решение не принято. */
export async function quoteAwaitsApproval(quoteId: string): Promise<boolean> {
  const [r] = await db().select({ id: schema.approvals.id }).from(schema.approvals)
    .where(and(eq(schema.approvals.entityType, "quote"), eq(schema.approvals.entityId, quoteId), eq(schema.approvals.status, "pending"))).limit(1);
  return !!r;
}

export async function quoteByToken(token: string): Promise<Quote | null> {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) return null;
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.token, token));
  return q ?? null;
}

export async function latestQuote(orderId: string) {
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.orderId, orderId)).orderBy(desc(schema.quotes.version)).limit(1);
  return q ?? null;
}
