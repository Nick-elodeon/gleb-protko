/**
 * Erasure and pseudonymisation of one client (privacy-security S6, GDPR Art. 17; accounting law: financial documents stay).
 *
 *   const plan = await planErasure(contactId)                       // dry run: what goes, what stays and why, what blocks
 *   const res  = await withTx((tx) => executeErasure(tx, contactId, { actor, force, label: "Клиент №12", requestNumber: 12 }))
 *
 * ONE definition of every step (`STEPS`): `count` is what the dry run reports, `apply` is what the real run does and returns the
 * number of rows it really touched. The test compares the two lists, so the preview cannot drift from the action.
 *
 * What stays (pseudonymised, amounts and dates kept): orders with payments / a sent or accepted quote / still open / done with a total,
 * their quotes (sent, accepted), deals tied to them, ALL payments, bookings with an amount or a payment or a future start, passes with
 * a price or a payment, and the contact row itself (name → «Клиент №N», contacts and notes cleared) as the anchor of those rows.
 * What goes: conversations and messages, timeline, feedback, health questionnaires, comments, attachments (files too), tasks,
 * client links, notifications, subscriptions; consent rows keep only purpose, status and date; audit rows lose their values.
 * A contact with nothing financial is deleted outright.
 *
 * Irreversible by design: the audit row and the ledger row carry counts and a salted hash, never personal data. Files are removed
 * from storage after the commit (`finishStorageCleanup`); their keys wait in the ledger until then.
 */
import { and, eq, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { createHash, randomBytes } from "node:crypto";
import { db, schema } from "../db";
import { env } from "../env";
import { mutate, type Actor, type Tx } from "../mutate";
import { toCents } from "../money";
import { deleteObject } from "../storage";

type Q = Tx | ReturnType<typeof db>;
const DAY = 86_400_000;

export type StepAction = "delete" | "pseudonymize" | "scrub" | "keep";
export type ErasureStep = { key: string; label: string; action: StepAction; count: number; why: string; stays?: boolean };
export type Blocker = { code: "active_orders" | "debt" | "future_bookings"; text: string; count: number; cents?: number };
export type ErasurePlan = {
  contactId: string;
  /** The contact row stays as the anchor of financial records (pseudonymised) or is deleted. */
  contactStays: boolean;
  steps: ErasureStep[];
  blockers: Blocker[];
  /** Files that will be removed from storage (private attachments only). */
  files: { count: number; bytes: number };
  /** Already erased before: the contact is a pseudonym. */
  alreadyErased: boolean;
};
export type ErasureResult = { counts: Record<string, number>; contactStays: boolean; storagePending: string[]; ledgerId: string };

export class ErasureError extends Error {
  httpStatus = 409;
  constructor(message: string, public code: string = "erasure") { super(message); }
}

// ------------------------------------------------------------------ context

type Ctx = {
  contactId: string;
  now: Date;
  convIds: string[];
  orders: (typeof schema.orders.$inferSelect)[];
  deals: (typeof schema.deals.$inferSelect)[];
  quotes: (typeof schema.quotes.$inferSelect)[];
  payments: (typeof schema.payments.$inferSelect)[];
  bookings: (typeof schema.bookings.$inferSelect)[];
  passes: (typeof schema.passes.$inferSelect)[];
  taskIds: string[];
  feedbackIds: string[];
  waiverIds: string[];
  keepOrderIds: string[]; dropOrderIds: string[];
  keepDealIds: string[]; dropDealIds: string[];
  keepQuoteIds: string[]; dropQuoteIds: string[];
  keepBookingIds: string[]; dropBookingIds: string[];
  keepPassIds: string[]; dropPassIds: string[];
  contactStays: boolean;
  /** type → ids of everything that belongs to the client (comments, files, links, approvals… hang on these). */
  ents: Record<string, string[]>;
};

const ids = <T extends { id: string }>(rows: T[]) => rows.map((r) => r.id);
const has = (a: readonly string[]) => a.length > 0;
const inA = (col: AnyPgColumn, a: readonly string[]): SQL => (a.length ? inArray(col, a as string[]) : sql`false`);

/** `(entity_type = t and entity_id in ids) or …` for polymorphic tables. */
function entFilter(typeCol: AnyPgColumn, idCol: AnyPgColumn, ents: Record<string, string[]>): SQL {
  const parts = Object.entries(ents).filter(([, v]) => v.length).map(([t, v]) => and(eq(typeCol, t), inArray(idCol, v)));
  return parts.length ? (or(...parts) as SQL) : sql`false`;
}

async function loadCtx(q: Q, contactId: string, now: Date): Promise<Ctx> {
  const S = schema;
  const convs = await q.select({ id: S.conversations.id }).from(S.conversations).where(eq(S.conversations.contactId, contactId));
  const orders = await q.select().from(S.orders).where(eq(S.orders.contactId, contactId));
  const orderIds = ids(orders);
  const deals = await q.select().from(S.deals).where(eq(S.deals.contactId, contactId));
  const dealIds = ids(deals);
  const quotes = (orderIds.length || dealIds.length)
    ? await q.select().from(S.quotes).where(or(inA(S.quotes.orderId, orderIds), inA(S.quotes.dealId, dealIds)))
    : [];
  const payments = await q.select().from(S.payments).where(eq(S.payments.contactId, contactId));
  const bookings = await q.select().from(S.bookings).where(eq(S.bookings.contactId, contactId));
  const passes = await q.select().from(S.passes).where(eq(S.passes.contactId, contactId));
  const taskIds = ids(await q.select({ id: S.tasks.id }).from(S.tasks).where(or(eq(S.tasks.contactId, contactId), inA(S.tasks.orderId, orderIds), inA(S.tasks.dealId, dealIds))));
  const feedbackIds = ids(await q.select({ id: S.feedback.id }).from(S.feedback).where(eq(S.feedback.contactId, contactId)));
  const waiverIds = ids(await q.select({ id: S.waivers.id }).from(S.waivers).where(eq(S.waivers.contactId, contactId)));

  // ---- what the law keeps
  const payOrder = new Set(payments.map((p) => p.orderId).filter(Boolean) as string[]);
  const payDeal = new Set(payments.map((p) => p.dealId).filter(Boolean) as string[]);
  const payBooking = new Set(payments.map((p) => p.bookingId).filter(Boolean) as string[]);
  const payPass = new Set(payments.map((p) => p.passId).filter(Boolean) as string[]);
  const sentQuoteOrder = new Set(quotes.filter((x) => x.status === "sent" || x.status === "accepted").map((x) => x.orderId).filter(Boolean) as string[]);
  const open = (stage: string) => stage !== "done" && stage !== "cancelled";
  const keepOrder = (o: (typeof orders)[number]) => payOrder.has(o.id) || sentQuoteOrder.has(o.id) || open(o.stage) || (o.stage === "done" && toCents(o.total) > 0);
  const keepOrderIds = ids(orders.filter(keepOrder));
  const dropOrderIds = ids(orders.filter((o) => !keepOrder(o)));
  const keepOrderSet = new Set(keepOrderIds);
  const keepQuote = (x: (typeof quotes)[number]) => x.status !== "draft" && ((x.orderId && keepOrderSet.has(x.orderId)) || (x.dealId && !x.orderId));
  const keepDealsViaOrders = new Set(orders.filter((o) => keepOrderSet.has(o.id)).map((o) => o.dealId).filter(Boolean) as string[]);
  const keepDeal = (d: (typeof deals)[number]) => payDeal.has(d.id) || keepDealsViaOrders.has(d.id) || (d.status === "won" && toCents(d.value) > 0);
  const keepDealIds = ids(deals.filter(keepDeal));
  const keepDealSet = new Set(keepDealIds);
  const keepQuoteIds = ids(quotes.filter((x) => keepQuote(x) && (x.orderId ? keepOrderSet.has(x.orderId) : !!x.dealId && keepDealSet.has(x.dealId))));
  const keepQuoteSet = new Set(keepQuoteIds);
  const keepBooking = (b: (typeof bookings)[number]) => toCents(b.amount) > 0 || payBooking.has(b.id) || (b.status === "booked" && b.startsAt > now);
  const keepPass = (p: (typeof passes)[number]) => toCents(p.price) > 0 || payPass.has(p.id);
  const keepBookingIds = ids(bookings.filter(keepBooking));
  const keepPassIds = ids(passes.filter(keepPass));
  const contactStays = payments.length > 0 || keepOrderIds.length > 0 || keepDealIds.length > 0 || keepQuoteIds.length > 0 || keepBookingIds.length > 0 || keepPassIds.length > 0;

  const ents: Record<string, string[]> = {
    contact: [contactId], conversation: ids(convs), order: orderIds, deal: dealIds, quote: ids(quotes), booking: ids(bookings),
    task: taskIds, payment: ids(payments), waiver: waiverIds, feedback: feedbackIds, pass: ids(passes),
  };
  return {
    contactId, now, convIds: ids(convs), orders, deals, quotes, payments, bookings, passes, taskIds, feedbackIds, waiverIds,
    keepOrderIds, dropOrderIds, keepDealIds, dropDealIds: ids(deals).filter((i) => !keepDealSet.has(i)),
    keepQuoteIds, dropQuoteIds: ids(quotes).filter((i) => !keepQuoteSet.has(i)),
    keepBookingIds, dropBookingIds: ids(bookings).filter((i) => !keepBookingIds.includes(i)),
    keepPassIds, dropPassIds: ids(passes).filter((i) => !keepPassIds.includes(i)),
    contactStays, ents,
  };
}

// ------------------------------------------------------------------ steps

type Step = {
  key: string; label: string; action: StepAction; why: string; stays?: boolean;
  count: (q: Q, c: Ctx) => Promise<number>;
  apply: (tx: Tx, c: Ctx, o: ApplyOpts) => Promise<number>;
};
type ApplyOpts = { label: string; storage: { keys: Set<string>; bytes: number } };

async function countWhere(q: Q, table: PgTable, where: SQL | undefined): Promise<number> {
  const [r] = await q.select({ n: sql<number>`count(*)::int` }).from(table).where(where);
  return r?.n ?? 0;
}

/** Attachments of the client and the private assets that become orphans when they go. */
async function clientAttachments(q: Q, c: Ctx) {
  const A = schema.attachments;
  const rows = await q.select({ id: A.id, assetId: A.assetId }).from(A).where(entFilter(A.entityType, A.entityId, c.ents));
  // Comments of the client carry attachments too (commentId).
  const commentIds = await clientCommentIds(q, c);
  const viaComments = commentIds.length ? await q.select({ id: A.id, assetId: A.assetId }).from(A).where(inArray(A.commentId, commentIds)) : [];
  const all = new Map<string, string>();
  for (const r of [...rows, ...viaComments]) all.set(r.id, r.assetId);
  return all;
}
async function clientCommentIds(q: Q, c: Ctx): Promise<string[]> {
  const K = schema.comments;
  return ids(await q.select({ id: K.id }).from(K).where(entFilter(K.entityType, K.entityId, c.ents)));
}
/** Private assets that no attachment outside the client's set still uses. */
async function orphanAssets(q: Q, c: Ctx) {
  const att = await clientAttachments(q, c);
  const assetIds = [...new Set(att.values())];
  if (!assetIds.length) return { att: [...att.keys()], assets: [] as { id: string; key: string; thumb: string | null; bytes: number }[] };
  const A = schema.attachments, S = schema.assets;
  const attIds = [...att.keys()];
  const stillUsed = new Set((await q.select({ a: A.assetId }).from(A).where(and(inArray(A.assetId, assetIds), notInArray(A.id, attIds), isNull(A.deletedAt)))).map((r) => r.a));
  const assets = (await q.select({ id: S.id, key: S.storageKey, thumb: S.thumbKey, bytes: S.bytes }).from(S)
    .where(and(inArray(S.id, assetIds), eq(S.visibility, "private"), isNull(S.deletedAt)))).filter((a) => !stillUsed.has(a.id));
  return { att: [...att.keys()], assets };
}

const approvalKinds = sql`${schema.approvals.kind} not like 'data.%'`;

/**
 * 0028: перенесённое из Bitrix по этим записям (контакт, сделки): зашифрованные значения и сырой архив исходника удаляются,
 * внешний ID остаётся. Пока человек есть в Bitrix, повторный перенос снова создаст его карточку: удалять нужно и в Bitrix.
 */
async function dropImported(tx: Tx, ids: string[]) {
  if (!ids.length) return;
  await tx.delete(schema.sensitiveValues).where(inArray(schema.sensitiveValues.entityId, ids));
  await tx.execute(sql`delete from source_archive a using external_refs r where r.system = a.system and r.kind = a.kind and r.external_id = a.external_id
    and r.local_id in (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)})`);
}

const STEPS: Step[] = [
  {
    key: "messages", label: "Сообщения", action: "delete", why: "Переписка не нужна для учёта: удаляется целиком.",
    count: async (q, c) => (c.convIds.length ? countWhere(q, schema.messages, inArray(schema.messages.conversationId, c.convIds)) : 0),
    apply: async (tx, c) => (c.convIds.length ? (await tx.delete(schema.messages).where(inArray(schema.messages.conversationId, c.convIds)).returning({ id: schema.messages.id })).length : 0),
  },
  {
    key: "conversations", label: "Диалоги", action: "delete", why: "Диалоги в Instagram, WhatsApp и Telegram остаются у самих сервисов: сообщите клиенту (список ниже).",
    count: async (_q, c) => c.convIds.length,
    apply: async (tx, c) => (c.convIds.length ? (await tx.delete(schema.conversations).where(inArray(schema.conversations.id, c.convIds)).returning({ id: schema.conversations.id })).length : 0),
  },
  {
    key: "activities", label: "История клиента (лента)", action: "delete", why: "Строки ленты содержат имена и тексты.",
    count: (q, c) => countWhere(q, schema.activities, eq(schema.activities.contactId, c.contactId)),
    apply: async (tx, c) => (await tx.delete(schema.activities).where(eq(schema.activities.contactId, c.contactId)).returning({ id: schema.activities.id })).length,
  },
  {
    // M6 (MARKETING-PLAN 5.7, 6.3): touches, visitor links, lead attribution, the conversion journal, calls, Lead Ads ids of the contact.
    key: "tracking", label: "Сквозная аналитика (касания, атрибуция, конверсии, звонки)", action: "delete", why: "Связь человека с рекламой не нужна после удаления: удаляется целиком. Отправленное в Meta / Google отозвать нельзя; новые отправки прекращаются.",
    count: async (q, c) => (await countWhere(q, schema.leadAttribution, eq(schema.leadAttribution.contactId, c.contactId))) + (await countWhere(q, schema.touchpoints, eq(schema.touchpoints.contactId, c.contactId))) + (await countWhere(q, schema.conversionEvents, eq(schema.conversionEvents.contactId, c.contactId))) + (await countWhere(q, schema.callEvents, eq(schema.callEvents.contactId, c.contactId))) + (await countWhere(q, schema.visitorLinks, eq(schema.visitorLinks.contactId, c.contactId))),
    apply: async (tx, c) => (await import("../tracking/prune")).eraseTrackingOf(tx, c.contactId),
  },
  {
    key: "feedback", label: "Отзывы", action: "delete", why: "Текст отзыва — личные данные. Уже опубликованный пост остаётся (клиент разрешил публикацию): снимите его вручную, если клиент просит.",
    count: async (_q, c) => c.feedbackIds.length,
    apply: async (tx, c) => (c.feedbackIds.length ? (await tx.delete(schema.feedback).where(inArray(schema.feedback.id, c.feedbackIds)).returning({ id: schema.feedback.id })).length : 0),
  },
  {
    key: "waivers", label: "Анкеты здоровья", action: "delete", why: "Данные о здоровье (Art. 9) удаляются полностью, вместе с подписью и отпечатком адреса.",
    count: async (_q, c) => c.waiverIds.length,
    apply: async (tx, c) => (c.waiverIds.length ? (await tx.delete(schema.waivers).where(inArray(schema.waivers.id, c.waiverIds)).returning({ id: schema.waivers.id })).length : 0),
  },
  {
    key: "consents", label: "Согласия", action: "scrub", why: "Остаётся только цель, статус и дата (доказательство, что согласие было и отозвано); текст доказательств, ip-отпечаток и заметки стираются. Действующие согласия закрываются записью об отзыве.",
    count: (q, c) => countWhere(q, schema.consentRecords, eq(schema.consentRecords.contactId, c.contactId)),
    apply: async (tx, c) => {
      const R = schema.consentRecords;
      if (!c.contactStays) return (await tx.delete(R).where(eq(R.contactId, c.contactId)).returning({ id: R.id })).length;
      const rows = await tx.select().from(R).where(eq(R.contactId, c.contactId)).orderBy(R.createdAt);
      const latest = new Map<string, (typeof rows)[number]>();
      for (const r of rows) latest.set(r.purpose, r);
      const n = (await tx.update(R).set({ evidence: {}, channel: null, actorId: null }).where(eq(R.contactId, c.contactId)).returning({ id: R.id })).length;
      for (const r of latest.values()) {
        if (r.status === "granted") await tx.insert(R).values({ contactId: c.contactId, purpose: r.purpose, status: "withdrawn", source: "staff", textVersion: "erasure", evidence: {}, createdAt: new Date(Math.max(c.now.getTime(), r.createdAt.getTime() + 1)) });
      }
      return n;
    },
  },
  {
    key: "pool_consents", label: "Согласия на фото (пул материалов)", action: "scrub", why: "Личные согласия на фото клиента отзываются, его снимки в пуле уходят на паузу, по уже вышедшим постам создаются задачи. Журнал согласий остаётся как доказательство.",
    count: (q, c) => countWhere(q, schema.materialConsents, and(eq(schema.materialConsents.contactId, c.contactId), isNull(schema.materialConsents.revokedAt))),
    apply: async (tx, c) => {
      const { revokeAllForContact } = await import("../pool/consent");
      return revokeAllForContact(tx, c.contactId, { kind: "system" }, c.now);
    },
  },
  {
    key: "comments", label: "Комментарии команды", action: "delete", why: "Внутренние заметки о клиенте и его заказах могут содержать личные данные.",
    count: async (q, c) => (await clientCommentIds(q, c)).length,
    apply: async (tx, c) => {
      const ck = await clientCommentIds(tx, c);
      return ck.length ? (await tx.delete(schema.comments).where(inArray(schema.comments.id, ck)).returning({ id: schema.comments.id })).length : 0;
    },
  },
  {
    key: "attachments", label: "Вложения и фото", action: "delete", why: "Фото замеров, документы и файлы клиента удаляются из хранилища. Публичные материалы для соцсетей не затрагиваются.",
    count: async (q, c) => (await clientAttachments(q, c)).size,
    apply: async (tx, c, o) => {
      const { att, assets } = await orphanAssets(tx, c);
      if (att.length) await tx.delete(schema.attachments).where(inArray(schema.attachments.id, att));
      for (const a of assets) {
        await tx.update(schema.assets).set({ deletedAt: c.now, originalName: null, description: null, transcript: null, tags: [] }).where(eq(schema.assets.id, a.id));
        o.storage.keys.add(a.key); if (a.thumb) o.storage.keys.add(a.thumb); o.storage.bytes += a.bytes;
      }
      return att.length;
    },
  },
  {
    key: "tasks", label: "Задачи по клиенту", action: "delete", why: "В названиях и описаниях задач — имена и тексты сообщений.",
    count: async (_q, c) => c.taskIds.length,
    apply: async (tx, c) => {
      if (!c.taskIds.length) return 0;
      await tx.delete(schema.taskChecklistItems).where(inArray(schema.taskChecklistItems.taskId, c.taskIds));
      return (await tx.delete(schema.tasks).where(inArray(schema.tasks.id, c.taskIds)).returning({ id: schema.tasks.id })).length;
    },
  },
  {
    key: "links", label: "Ссылки клиента (КП, заказ, анкета, отзыв)", action: "delete", why: "Все ссылки перестают открываться (410).",
    count: (q, c) => countWhere(q, schema.clientLinks, or(eq(schema.clientLinks.contactId, c.contactId), entFilter(schema.clientLinks.refType, schema.clientLinks.refId, c.ents))),
    apply: async (tx, c) => (await tx.delete(schema.clientLinks).where(or(eq(schema.clientLinks.contactId, c.contactId), entFilter(schema.clientLinks.refType, schema.clientLinks.refId, c.ents))).returning({ id: schema.clientLinks.id })).length,
  },
  {
    key: "approvals", label: "Решения по объектам клиента", action: "scrub", why: "Тексты карточек стираются, ждущие решения отменяются; остаётся факт, вид и дата решения.",
    count: (q, c) => countWhere(q, schema.approvals, and(entFilter(schema.approvals.entityType, schema.approvals.entityId, c.ents), approvalKinds)),
    apply: async (tx, c, o) => {
      const A = schema.approvals;
      return (await tx.update(A).set({
        title: o.label, summary: "", payload: {}, preview: {}, editedPayload: null, why: "", comment: null, rejectReason: null,
        status: sql`case when ${A.status} = 'pending' then 'cancelled' else ${A.status} end`,
        closedReason: sql`case when ${A.status} = 'pending' then 'Данные клиента удалены' else ${A.closedReason} end`,
      }).where(and(entFilter(A.entityType, A.entityId, c.ents), approvalKinds)).returning({ id: A.id })).length;
    },
  },
  {
    key: "notifications", label: "Уведомления сотрудникам", action: "delete", why: "В заголовках — имена клиента.",
    count: (q, c) => countWhere(q, schema.notifications, entFilter(schema.notifications.entityType, schema.notifications.entityId, c.ents)),
    apply: async (tx, c) => (await tx.delete(schema.notifications).where(entFilter(schema.notifications.entityType, schema.notifications.entityId, c.ents)).returning({ id: schema.notifications.id })).length,
  },
  {
    key: "subscriptions", label: "Подписки на объекты", action: "delete", why: "Подписки сотрудников на карточки клиента.",
    count: (q, c) => countWhere(q, schema.subscriptions, entFilter(schema.subscriptions.entityType, schema.subscriptions.entityId, c.ents)),
    apply: async (tx, c) => (await tx.delete(schema.subscriptions).where(entFilter(schema.subscriptions.entityType, schema.subscriptions.entityId, c.ents)).returning({ id: schema.subscriptions.entityId })).length,
  },
  {
    key: "ai_runs", label: "Журнал ИИ-обработки", action: "scrub", why: "Входные и выходные тексты, ошибки стираются; остаются агент, дата, стоимость (статистика).",
    count: (q, c) => countWhere(q, schema.aiRuns, sql`${schema.aiRuns.contactIds} @> ARRAY[${c.contactId}]::uuid[]`),
    apply: async (tx, c) => {
      const R = schema.aiRuns;
      return (await tx.update(R).set({ input: null, output: null, issues: null, error: null, reviewNote: null, contactIds: sql`array_remove(${R.contactIds}, ${c.contactId}::uuid)` })
        .where(sql`${R.contactIds} @> ARRAY[${c.contactId}]::uuid[]`).returning({ id: R.id })).length;
    },
  },
  {
    key: "automation_runs", label: "Журнал запусков процессов", action: "scrub", why: "Шаги запусков могут нести тексты сообщений: стираются, остаются статус и время.",
    count: (q, c) => countWhere(q, schema.automationRuns, eq(schema.automationRuns.contactId, c.contactId)),
    apply: async (tx, c) => (await tx.update(schema.automationRuns).set({ steps: [], reason: null, error: null, contactId: null }).where(eq(schema.automationRuns.contactId, c.contactId)).returning({ id: schema.automationRuns.id })).length,
  },
  {
    key: "audit", label: "Журнал действий (аудит)", action: "scrub", why: "Строки остаются (кто, что, когда), значения «было → стало» заменяются пометкой: в них могли быть имя, телефон, адрес.",
    count: (q, c) => countWhere(q, schema.auditLog, and(entFilter(schema.auditLog.entityType, schema.auditLog.entityId, c.ents), sql`not (${schema.auditLog.changes} ? '_redacted')`)),
    apply: async (tx, c) => (await tx.update(schema.auditLog).set({ changes: sql`jsonb_build_object('_redacted', jsonb_build_array(null, 'data.erased'))` })
      .where(and(entFilter(schema.auditLog.entityType, schema.auditLog.entityId, c.ents), sql`not (${schema.auditLog.changes} ? '_redacted')`)).returning({ id: schema.auditLog.id })).length,
  },
  // ---- what stays, pseudonymised
  {
    key: "orders_keep", label: "Заказы (договорные и финансовые)", action: "pseudonymize", stays: true,
    why: "Есть оплата, отправленное КП, заказ в работе или выполненный с суммой: хранится по закону о бухгалтерском учёте (до 5 лет). Адрес и заметки убираются, суммы и даты остаются.",
    count: async (_q, c) => c.keepOrderIds.length,
    apply: async (tx, c) => {
      let n = 0;
      for (const o of c.orders.filter((x) => c.keepOrderIds.includes(x.id))) {
        const items = (o.items ?? []).map(({ note: _n, ...rest }) => rest);
        await tx.update(schema.orders).set({ address: "", note: "", items }).where(eq(schema.orders.id, o.id));
        n++;
      }
      return n;
    },
  },
  {
    key: "orders_drop", label: "Заказы без финансовой истории", action: "delete",
    why: "Отменённые или пустые заказы без оплат и отправленных КП.",
    count: async (_q, c) => c.dropOrderIds.length,
    apply: async (tx, c) => (c.dropOrderIds.length ? (await tx.delete(schema.orders).where(inArray(schema.orders.id, c.dropOrderIds)).returning({ id: schema.orders.id })).length : 0),
  },
  {
    key: "quotes_keep", label: "КП (отправленные и принятые)", action: "pseudonymize", stays: true,
    why: "Документ к заказу: номер, строки, суммы и даты остаются; ссылка клиента отозвана.",
    count: async (_q, c) => c.keepQuoteIds.length,
    apply: async (tx, c) => (c.keepQuoteIds.length
      ? (await tx.update(schema.quotes).set({ token: randomBytes(16).toString("hex"), revokedAt: c.now }).where(inArray(schema.quotes.id, c.keepQuoteIds)).returning({ id: schema.quotes.id })).length : 0),
  },
  {
    key: "quotes_drop", label: "КП-черновики", action: "delete", why: "Черновики не являются документами учёта.",
    count: async (_q, c) => c.dropQuoteIds.length,
    apply: async (tx, c) => (c.dropQuoteIds.length ? (await tx.delete(schema.quotes).where(inArray(schema.quotes.id, c.dropQuoteIds)).returning({ id: schema.quotes.id })).length : 0),
  },
  {
    key: "deals_keep", label: "Сделки, связанные с заказами и оплатами", action: "pseudonymize", stays: true,
    why: "Сумма, этап и даты остаются; название и причина отказа заменяются.",
    count: async (_q, c) => c.keepDealIds.length,
    apply: async (tx, c, o) => {
      if (!c.keepDealIds.length) return 0;
      await dropImported(tx, c.keepDealIds);
      return (await tx.update(schema.deals).set({ title: `Сделка: ${o.label}`, lostReason: null, custom: {} }).where(inArray(schema.deals.id, c.keepDealIds)).returning({ id: schema.deals.id })).length;
    },
  },
  {
    key: "deals_drop", label: "Прочие сделки", action: "delete", why: "Без заказов и оплат.",
    count: async (_q, c) => c.dropDealIds.length,
    apply: async (tx, c) => {
      if (!c.dropDealIds.length) return 0;
      await dropImported(tx, c.dropDealIds);
      await tx.delete(schema.dealProductRows).where(inArray(schema.dealProductRows.dealId, c.dropDealIds));
      return (await tx.delete(schema.deals).where(inArray(schema.deals.id, c.dropDealIds)).returning({ id: schema.deals.id })).length;
    },
  },
  {
    key: "payments", label: "Платежи", action: "pseudonymize", stays: true,
    why: "Финансовый документ: хранится по закону. Сумма, способ, дата и связь с заказом остаются; примечание (может содержать имя) стирается.",
    count: async (_q, c) => c.payments.length,
    apply: async (tx, c) => (c.payments.length ? (await tx.update(schema.payments).set({ note: "" }).where(inArray(schema.payments.id, ids(c.payments))).returning({ id: schema.payments.id })).length : 0),
  },
  {
    key: "bookings_keep", label: "Записи с суммой, оплатой или в будущем", action: "pseudonymize", stays: true,
    why: "Сумма и дата остаются для учёта и расписания; отпечаток клиента и сырые данные Altegio стираются.",
    count: async (_q, c) => c.keepBookingIds.length,
    apply: async (tx, c) => (c.keepBookingIds.length
      ? (await tx.update(schema.bookings).set({ clientHash: null, raw: {} }).where(inArray(schema.bookings.id, c.keepBookingIds)).returning({ id: schema.bookings.id })).length : 0),
  },
  {
    key: "bookings_drop", label: "Прочие записи", action: "delete", why: "Бесплатные и прошедшие записи без оплаты.",
    count: async (_q, c) => c.dropBookingIds.length,
    apply: async (tx, c) => (c.dropBookingIds.length ? (await tx.delete(schema.bookings).where(inArray(schema.bookings.id, c.dropBookingIds)).returning({ id: schema.bookings.id })).length : 0),
  },
  {
    key: "passes_keep", label: "Абонементы с ценой или оплатой", action: "pseudonymize", stays: true,
    why: "Финансовая запись: название, цена и сроки остаются (личных данных в них нет).",
    count: async (_q, c) => c.keepPassIds.length,
    apply: async (_tx, c) => c.keepPassIds.length,
  },
  {
    key: "passes_drop", label: "Прочие абонементы", action: "delete", why: "Без цены и оплат.",
    count: async (_q, c) => c.dropPassIds.length,
    apply: async (tx, c) => (c.dropPassIds.length ? (await tx.delete(schema.passes).where(inArray(schema.passes.id, c.dropPassIds)).returning({ id: schema.passes.id })).length : 0),
  },
  {
    key: "contact", label: "Карточка клиента", action: "delete",
    why: "Если есть финансовые записи, карточка остаётся как «Клиент №…» без имени, телефона, e-mail, мессенджеров, адреса, заметок и профиля; иначе удаляется совсем.",
    count: async () => 1,
    apply: async (tx, c, o) => {
      const C = schema.contacts;
      await dropImported(tx, [c.contactId]);
      if (!c.contactStays) return (await tx.delete(C).where(eq(C.id, c.contactId)).returning({ id: C.id })).length;
      return (await tx.update(C).set({
        name: o.label, phone: null, email: null, igUsername: null, igUserId: null, telegramId: null, telegramUsername: null, address: null,
        note: "", consent: {}, altegioClientId: null, profile: {}, birthday: null, tags: [], phones: [], emails: [], custom: {}, sourceDetail: null,
      }).where(eq(C.id, c.contactId)).returning({ id: C.id })).length;
    },
  },
];

export const ERASURE_STEP_KEYS = STEPS.map((s) => s.key);

/** Label of a pseudonymised client. Without a number (a dry run) it is «Клиент №…». */
export const pseudonym = (n?: number | null) => (n ? `Клиент №${n}` : "Клиент №…");

/** What stays by law and what does not, in words, for the wizard. Static part of the «остаётся и почему» list. */
export const OUTSIDE_NOTES = [
  "Диалоги в Instagram, WhatsApp и Telegram остаются на стороне Meta и Telegram: клиент удаляет их сам или вы просите это письменно.",
  "Записи клиента в Altegio удаляются там вручную (или по запросу в поддержку Altegio).",
  "Резервные копии базы хранятся до 14 дней и будут вычищены сами; при восстановлении из копии удаление применяется заново (журнал стираний).",
  "Журнал событий (domain_events) содержит только идентификаторы и суммы, без имён и текстов.",
];

// ------------------------------------------------------------------ dry run

async function isErased(q: Q, contactId: string): Promise<boolean> {
  const [r] = await q.select({ n: sql<number>`count(*)::int` }).from(schema.erasureLedger).where(eq(schema.erasureLedger.idHash, ledgerHash(contactId)));
  return (r?.n ?? 0) > 0;
}

/** Blockers: an active order, a debt, a future visit. They stop the request unless the owner confirms explicitly. */
export function blockersOf(c: Pick<Ctx, "orders" | "bookings" | "now">): Blocker[] {
  const out: Blocker[] = [];
  const active = c.orders.filter((o) => o.stage !== "done" && o.stage !== "cancelled");
  if (active.length) out.push({ code: "active_orders", count: active.length, text: `Активных заказов: ${active.length} (№${active.map((o) => o.number).slice(0, 5).join(", №")}). Они останутся в учёте без личных данных.` });
  const debt = c.orders.filter((o) => o.stage !== "cancelled").reduce((s, o) => s + Math.max(0, toCents(o.total) - toCents(o.paid)), 0);
  const debtCount = c.orders.filter((o) => o.stage !== "cancelled" && toCents(o.total) - toCents(o.paid) > 0).length;
  if (debt > 0) out.push({ code: "debt", count: debtCount, cents: debt, text: `Есть долг по заказам: ${(debt / 100).toFixed(2)} €. После стирания взыскивать его будет не с кого назвать.` });
  const fut = c.bookings.filter((b) => b.status === "booked" && b.startsAt > c.now);
  if (fut.length) out.push({ code: "future_bookings", count: fut.length, text: `Будущих записей: ${fut.length}. Они останутся в расписании без имени.` });
  return out;
}

export async function planErasure(contactId: string, opts: { now?: Date; q?: Q } = {}): Promise<ErasurePlan> {
  const q = opts.q ?? db();
  const now = opts.now ?? new Date();
  const [exists] = await q.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!exists) throw new ErasureError("Клиент не найден: возможно, его уже удалили.", "not_found");
  const c = await loadCtx(q, contactId, now);
  const steps: ErasureStep[] = [];
  for (const s of STEPS) {
    const count = await s.count(q, c);
    // The contact step is a deletion only when nothing financial stays.
    const action: StepAction = s.key === "contact" ? (c.contactStays ? "pseudonymize" : "delete") : s.action;
    steps.push({ key: s.key, label: s.label, action, count, why: s.why, stays: s.stays || (s.key === "contact" && c.contactStays) || undefined });
  }
  const { assets } = await orphanAssets(q, c);
  return {
    contactId, contactStays: c.contactStays, steps, blockers: blockersOf(c), files: { count: assets.length, bytes: assets.reduce((s, a) => s + a.bytes, 0) },
    alreadyErased: await isErased(q, contactId),
  };
}

/** The numbers of a plan as {step key: count}: what the real run must reproduce. */
export const planCounts = (p: ErasurePlan): Record<string, number> => Object.fromEntries(p.steps.map((s) => [s.key, s.count]));

// ------------------------------------------------------------------ real run

const ledgerHash = (contactId: string) => createHash("sha256").update(`erasure:${env().AUTH_SECRET}:${contactId}`).digest("hex");

export type ExecuteOpts = {
  actor: Actor;
  /** The owner confirmed erasure despite active orders / debt / future visits. */
  force?: boolean;
  /** Number of the request («Клиент №12»). */
  requestNumber?: number | null;
  requestId?: string | null;
  source?: "request" | "retention";
  now?: Date;
};

/**
 * Carry out the erasure in the caller's transaction. Rechecks the blockers under the row lock (something may have changed since the
 * approval). Returns the number of rows really touched per step. Files are removed after the commit by `finishStorageCleanup`.
 */
export async function executeErasure(tx: Tx, contactId: string, o: ExecuteOpts): Promise<ErasureResult> {
  const now = o.now ?? new Date();
  const [locked] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("update");
  if (!locked) throw new ErasureError("Клиент не найден: возможно, его уже удалили.", "not_found");
  if (await isErased(tx, contactId)) throw new ErasureError("Эти данные уже стёрты.", "already");
  const c = await loadCtx(tx, contactId, now);
  const blockers = blockersOf(c);
  if (blockers.length && !o.force) throw new ErasureError(`Нужно явное подтверждение: ${blockers.map((b) => b.text).join(" ")}`, "blockers");
  const opts: ApplyOpts = { label: pseudonym(o.requestNumber), storage: { keys: new Set(), bytes: 0 } };
  const counts: Record<string, number> = {};
  for (const s of STEPS) counts[s.key] = await s.apply(tx, c, opts);
  const storagePending = [...opts.storage.keys];
  const [ledger] = await tx.insert(schema.erasureLedger).values({
    idHash: ledgerHash(contactId), source: o.source ?? "request", requestNumber: o.requestNumber ?? null,
    summary: { counts, contactStays: c.contactStays, storagePending, forced: !!o.force && blockers.length > 0 },
  }).returning({ id: schema.erasureLedger.id });
  // The audit row: counts only. Its entity is the request (or the ledger row), never the client.
  await mutate(tx, {
    entityType: "data_request", entityId: o.requestId ?? ledger.id, action: "delete", actor: o.actor,
    changes: { erased: [null, true], contactStays: [null, c.contactStays], counts: [null, counts] },
  });
  return { counts, contactStays: c.contactStays, storagePending, ledgerId: ledger.id };
}

/**
 * Remove the files of an erased client from storage (after the commit). Keys that could not be removed stay in the ledger and are
 * retried by the daily worker. Returns how many keys were removed.
 */
export async function finishStorageCleanup(ledgerId?: string): Promise<number> {
  const L = schema.erasureLedger;
  const rows = await db().select().from(L).where(ledgerId ? eq(L.id, ledgerId) : sql`jsonb_array_length(coalesce(${L.summary}->'storagePending', '[]'::jsonb)) > 0`).limit(200);
  let removed = 0;
  for (const r of rows) {
    const pending = ((r.summary as { storagePending?: string[] }).storagePending ?? []);
    if (!pending.length) continue;
    const left: string[] = [];
    for (const key of pending) {
      try { await deleteObject(key); removed++; } catch { left.push(key); }
    }
    await db().update(L).set({ summary: { ...(r.summary as object), storagePending: left } }).where(eq(L.id, r.id));
  }
  return removed;
}

/** Salted hash used by the ledger (tests and the restore check). */
export const erasureHashOf = ledgerHash;

/** Ledger check after a restore from a backup: contacts whose erasure must be applied again. */
export async function ledgerHashes(): Promise<Set<string>> {
  return new Set((await db().select({ h: schema.erasureLedger.idHash }).from(schema.erasureLedger)).map((r) => r.h));
}

/** Fingerprint of the picture the owner decides on. Audit rows are left out: an export or a view must not make the card «Устарел». */
export function planFingerprint(plan: ErasurePlan): string {
  const { audit: _audit, ...counts } = planCounts(plan);
  void _audit;
  return createHash("sha1").update(JSON.stringify([counts, plan.blockers.map((b) => b.code)])).digest("hex").slice(0, 16);
}
