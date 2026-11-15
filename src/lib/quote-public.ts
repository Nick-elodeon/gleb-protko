/**
 * Публичное КП (волна 4, пакет 4A): ссылка клиента `/q/<token>`, «Принять», «Задать вопрос».
 * Ссылки живут в `client_links` (src/lib/links); старый `quotes.token` обслуживает только `/q-legacy`.
 * Правила quote.ts сохранены: единственное принятое КП по заказу; КП «на согласовании» и черновик по ссылке недоступны.
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "./db";
import type { Quote } from "./db/schema";
import { HttpError } from "./auth";
import { getSetting } from "./settings";
import { computeTotals, acceptQuoteTx, isExpired, QuoteConflict, quoteAwaitsApproval, vatSettings } from "./quote";
import { createLink, revokeLinksFor, linksFor, LINK_TTL_DAYS, type CreatedLink, type ClientLink } from "./links";
import { emit, mutate, withTx, type Actor, type Tx } from "./mutate";
import { addRigaDays, TZ, ymd } from "./time";
import type { Totals } from "./money";

/** «КП открыто N раз»: порог уведомления и процесса `hs.quote_hot`. */
export const QUOTE_VIEWS_THRESHOLD = 3;
/** Окно процесса: N открытий за столько часов от первого открытия без принятия. */
export const QUOTE_HOT_WINDOW_HOURS = 48;

/** Ошибка для клиента: publicPost отдаёт её текст как есть (httpStatus 4xx). */
export class PublicError extends Error {
  constructor(public httpStatus: number, message: string) {
    super(message);
  }
}
/** Внутренняя ошибка сервиса → понятный клиенту текст; всё неожиданное летит дальше (500, без параметров в логе). */
export function toPublicError(e: unknown): never {
  if (e instanceof QuoteConflict) throw new PublicError(409, "Это предложение уже заменено или по заказу принято другое. Свяжитесь с нами: пришлём актуальное.");
  if (e instanceof HttpError && e.status === 422) throw new PublicError(422, "В предложении нет позиций с ценой. Свяжитесь с нами.");
  throw e;
}

// ------------------------------------------------------------------ ответственный

/** Кому писать: ответственный по заказу, иначе по сделке; владельцы добавляются вызывающим. */
export async function responsibleOf(q: Pick<Quote, "orderId" | "dealId">): Promise<string | null> {
  if (q.orderId) {
    const [o] = await db().select({ a: schema.orders.assigneeId, dealId: schema.orders.dealId }).from(schema.orders).where(eq(schema.orders.id, q.orderId));
    if (o?.a) return o.a;
    if (o?.dealId) {
      const [d] = await db().select({ owner: schema.deals.ownerId }).from(schema.deals).where(eq(schema.deals.id, o.dealId));
      if (d?.owner) return d.owner;
    }
  }
  if (q.dealId) {
    const [d] = await db().select({ owner: schema.deals.ownerId }).from(schema.deals).where(eq(schema.deals.id, q.dealId));
    if (d?.owner) return d.owner;
  }
  return null;
}

// ------------------------------------------------------------------ ссылки: выпуск и отзыв (карточка КП)

/** Ссылка живёт до «действует до» + запас из настроек (как раньше у `quoteLinkGraceDays`), без срока — 45 дней. */
export async function quoteLinkExpiry(q: Pick<Quote, "validUntil">, now = new Date()): Promise<Date> {
  const grace = await getSetting("homestory.quoteLinkGraceDays");
  const min = new Date(now.getTime() + 86_400_000);
  if (!q.validUntil) return new Date(now.getTime() + LINK_TTL_DAYS.quote * 86_400_000);
  const end = fromZonedTime(`${ymd(addRigaDays(new Date(`${q.validUntil}T12:00:00Z`), grace))}T23:59:59`, TZ);
  return end.getTime() > min.getTime() ? end : min;
}

/**
 * «Ссылка клиенту»: выпускает новую ссылку на КП и отзывает прежние (у КП одна живая ссылка).
 * Токен возвращается один раз. Недоступно для черновика и КП на согласовании.
 */
export async function issueQuoteLink(quoteId: string, actor: Actor): Promise<CreatedLink> {
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!q) throw new HttpError(404, "КП не найдено");
  if (q.status === "draft") throw new HttpError(409, "КП ещё не отправлено: сначала нажмите «Отправить клиенту».");
  if (await quoteAwaitsApproval(q.id)) throw new HttpError(409, "КП ждёт утверждения: ссылку можно выдать после решения.");
  let contactId: string | null = null;
  if (q.orderId) {
    const [o] = await db().select({ contactId: schema.orders.contactId }).from(schema.orders).where(eq(schema.orders.id, q.orderId));
    contactId = o?.contactId ?? null;
  }
  const expiresAt = await quoteLinkExpiry(q);
  return withTx(async (tx) => {
    await revokeLinksFor(tx, { type: "quote", id: q.id }, actor, "quote");
    return createLink(tx, {
      purpose: "quote", ref: { type: "quote", id: q.id }, contactId, business: "homestory", lang: q.language, expiresAt, data: { quoteVersion: q.version },
    }, actor);
  });
}

/** Отозвать ссылки КП: клиентские и старую (`quotes.revoked_at`). */
export async function revokeQuoteLinks(quoteId: string, actor: Actor): Promise<number> {
  return withTx(async (tx) => {
    const n = await revokeLinksFor(tx, { type: "quote", id: quoteId }, actor, "quote");
    const [r] = await tx.update(schema.quotes).set({ revokedAt: new Date() }).where(and(eq(schema.quotes.id, quoteId), isNull(schema.quotes.revokedAt))).returning({ id: schema.quotes.id });
    return n + (r ? 1 : 0);
  });
}

/** Просмотры КП для карточки: по КП — число открытий и время последнего (по всем ссылкам КП). */
export type ViewStat = { views: number; lastSeenAt: Date | null; firstSeenAt: Date | null; links: number; live: number };
export async function quoteViewStats(quoteIds: string[], now = new Date()): Promise<Map<string, ViewStat>> {
  const out = new Map<string, ViewStat>();
  if (!quoteIds.length) return out;
  const rows = await db().select().from(schema.clientLinks).where(and(eq(schema.clientLinks.purpose, "quote"), inArray(schema.clientLinks.refId, quoteIds)));
  for (const l of rows) {
    const s = out.get(l.refId) ?? { views: 0, lastSeenAt: null, firstSeenAt: null, links: 0, live: 0 };
    s.views += l.views; s.links += 1;
    if (!l.revokedAt && (!l.expiresAt || l.expiresAt > now)) s.live += 1;
    if (l.lastSeenAt && (!s.lastSeenAt || l.lastSeenAt > s.lastSeenAt)) s.lastSeenAt = l.lastSeenAt;
    if (l.firstSeenAt && (!s.firstSeenAt || l.firstSeenAt < s.firstSeenAt)) s.firstSeenAt = l.firstSeenAt;
    out.set(l.refId, s);
  }
  return out;
}

export { linksFor };
export type { ClientLink };

// ------------------------------------------------------------------ данные страницы

export type PublicQuoteView = {
  quote: Quote;
  /** Скрыть страницу (черновик или КП на согласовании): ведёт себя как «ссылка не действует». */
  hidden: boolean;
  firstName: string;
  orderNumber: number | null;
  totals: Totals;
  vat: { mode: "included" | "excluded" | "off"; rate: number; showLine: boolean };
  company: Awaited<ReturnType<typeof getCompany>>;
  greeting: string;
  expired: boolean;
  managerName: string;
};
const getCompany = () => getSetting("homestory.company");

/** Только безопасные поля: первое имя, позиции, итоги, условия, реквизиты компании (никогда телефон/адрес/почта клиента). */
export async function loadPublicQuote(quoteId: string): Promise<PublicQuoteView | null> {
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!q) return null;
  const hidden = q.status === "draft" || (await quoteAwaitsApproval(q.id));
  let firstName = "", orderNumber: number | null = null, managerName = "";
  if (q.orderId) {
    const [row] = await db().select({ name: schema.contacts.name, number: schema.orders.number, assigneeId: schema.orders.assigneeId }).from(schema.orders)
      .innerJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId)).where(eq(schema.orders.id, q.orderId));
    firstName = (row?.name ?? "").trim().split(/\s+/)[0] ?? "";
    orderNumber = row?.number ?? null;
    if (row?.assigneeId) {
      const [u] = await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, row.assigneeId));
      managerName = (u?.name ?? "").trim().split(/\s+/)[0] ?? "";
    }
  }
  const [liveVat, texts, company] = await Promise.all([vatSettings(), getSetting("homestory.quoteTexts"), getCompany()]);
  const vat = q.vat ?? liveVat;
  return {
    quote: q, hidden, firstName, orderNumber, totals: await computeTotals(q, vat), vat, company, managerName,
    greeting: texts[q.language]?.greeting ?? texts.ru.greeting, expired: isExpired(q),
  };
}

// ------------------------------------------------------------------ POST: принять / вопрос

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** «Принять» по ссылке: одна транзакция — принятие, аудит с именем, событие `quote.accepted` (→ Telegram владельцу). */
export async function acceptViaLink(tx: Tx, link: { id: string; refId: string }, name: string, actor: Actor): Promise<{ quoteId: string; already: boolean }> {
  // Lock order: the order row, then the quote row (same as acceptQuoteTx), so two versions accepted at once never deadlock.
  const [pre] = await tx.select({ orderId: schema.quotes.orderId }).from(schema.quotes).where(eq(schema.quotes.id, link.refId));
  if (pre?.orderId) await tx.select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.id, pre.orderId)).for("update");
  const [q] = await tx.select().from(schema.quotes).where(eq(schema.quotes.id, link.refId)).for("update");
  if (!q) throw new PublicError(410, "gone");
  if (q.status === "draft" || (await quoteAwaitsApproval(q.id))) throw new PublicError(410, "gone");
  if (q.status === "declined") throw new PublicError(409, "Это предложение заменено новой версией. Свяжитесь с нами: пришлём актуальное.");
  if (q.status !== "accepted" && isExpired(q)) throw new PublicError(409, "Срок действия предложения истёк. Свяжитесь с нами, чтобы обновить цены.");
  const who = norm(name).slice(0, 120);
  try {
    const r = await acceptQuoteTx(tx, q.id, undefined, { name: who });
    if (r.already) return { quoteId: q.id, already: true };
    await mutate(tx, {
      entityType: "quote", entityId: q.id, action: "status", actor,
      changes: { status: [q.status, "accepted"], acceptedBy: [null, who] },
    });
    await emit(tx, "quote.accepted", {
      data: { quoteId: q.id, orderId: q.orderId, number: q.number, acceptedBy: who, totalCents: r.totals.total },
      entity: { type: "quote", id: q.id }, business: "homestory", actor, dedupeKey: `quote.accepted:${q.id}`,
    });
    return { quoteId: q.id, already: false };
  } catch (e) {
    return toPublicError(e);
  }
}

/** Вопрос клиента → комментарий в обсуждении заказа (или сделки) + событие для уведомления ответственному. */
export async function questionViaLink(tx: Tx, link: { id: string; refType: string; refId: string }, p: { name?: string; text: string; contact?: string }, actor: Actor): Promise<{ commentId: string }> {
  const text = p.text.replace(/\r\n/g, "\n").trim();
  const by = norm(p.name ?? "") || "клиент";
  const contact = norm(p.contact ?? "");
  let target: { type: string; id: string } | null = null;
  let what = "";
  let quote: Quote | null = null;
  if (link.refType === "quote") {
    const [q] = await tx.select().from(schema.quotes).where(eq(schema.quotes.id, link.refId));
    if (!q || q.status === "draft") throw new PublicError(410, "gone");
    quote = q;
    target = q.orderId ? { type: "order", id: q.orderId } : q.dealId ? { type: "deal", id: q.dealId } : { type: "quote", id: q.id };
    what = `по КП №${q.number}`;
  } else if (link.refType === "order") {
    const [o] = await tx.select({ number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, link.refId));
    if (!o) throw new PublicError(410, "gone");
    target = { type: "order", id: link.refId };
    what = `по заказу №${o.number}`;
  } else throw new PublicError(410, "gone");
  const body = `Вопрос клиента ${what} (${by}${contact ? `, ${contact}` : ""}), отправлен со страницы по ссылке:\n\n${text}`.slice(0, 4000);
  const [c] = await tx.insert(schema.comments).values({ entityType: target.type, entityId: target.id, authorKind: "system", authorId: null, body }).returning({ id: schema.comments.id });
  await emit(tx, "comment.created", { data: { commentId: c.id, parentId: null }, entity: target, business: "homestory", actor });
  if (quote) {
    await emit(tx, "quote.question_asked", { data: { quoteId: quote.id, orderId: quote.orderId, number: quote.number, commentId: c.id }, entity: { type: "quote", id: quote.id }, business: "homestory", actor });
  } else {
    await emit(tx, "order.question_asked", { data: { orderId: target.id, commentId: c.id }, entity: target, business: "homestory", actor });
  }
  return { commentId: c.id };
}

/** Последние ссылки КП для карточки (без токенов). */
export async function quoteLinks(quoteId: string): Promise<ClientLink[]> {
  return linksFor({ type: "quote", id: quoteId });
}
