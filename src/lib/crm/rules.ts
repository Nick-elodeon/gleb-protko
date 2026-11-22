import { bookingConfirmation } from "./bookings";
import { and, eq, like, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact, Task } from "../db/schema";
import { getSetting } from "../settings";
import type { RuleCfg, RuleKey } from "../settings-defaults";
import { addRigaDays, ymd } from "../time";
import { fmt } from "../format";
import { fmtMoney, toCents } from "../money";
import { on, type CrmEvents } from "./events";
import { createAutoTask, completeByRefKey, closeOpenTasks, inWindow } from "./tasks";
import { fillTemplate } from "./constants";
import { localizedRuleText } from "./rule-texts";
import { legacySilenced } from "../engine/flags";

/**
 * The auto-task rules (settings.rules) — shared by the legacy event bus and the engine (wave 2A).
 *
 * Each rule is one exported builder (`quoteFollowupTask`, `measureReminderTask`, …) that both paths call with the same refKey,
 * so switching a rule to the engine never creates a second task. The legacy handlers below stay registered until every rule is
 * switched; each one first asks `legacySilenced(key)` and does nothing when the engine owns the rule.
 *
 *   quote_sent       -> quote_followup  (+3 days, «К отправке» draft)            engine: hs.quote_followup
 *   order_stage      -> measure_reminder (-24 h before the measurement)          engine: hs.measure_reminder
 *                       debt (+3 days after «Доставка»)                          engine: money.debt_reminder
 *   debt_reminder    -> «Напомнить о долге»: task in «К отправке» (button)       engine: money.debt_reminder
 *   booking_no_show  -> no_show         (+30 min, «К отправке» draft)            engine: polar.no_show
 *   payment_recorded -> closes the debt task when the order is paid in full     engine: crm.close_by_ref
 *   booking_created  -> closes open «new lead» tasks of this client             engine: crm.close_by_ref
 *                       + booking confirmation draft                             engine: polar.booking_confirm
 * The «new_lead» rule runs in ingestInbound (first message of a dialog)           engine: crm.new_lead
 */

/** event time + offset: whole days are calendar days in Riga (no ±1 h at the DST change), the rest are minutes. */
export function applyOffset(base: Date, offsetMin: number): Date {
  const days = Math.trunc(offsetMin / 1440);
  const rest = offsetMin - days * 1440;
  return new Date(addRigaDays(base, days).getTime() + rest * 60_000);
}

async function rule(key: RuleKey) {
  return (await getSetting("rules"))[key];
}

const firstName = (c: Pick<Contact, "name">) => c.name.split(" ")[0] || c.name;
export const channelOf = (c: Contact): Task["channel"] => (c.phone ? "whatsapp" : c.email ? "email" : null);

export async function contactOf(id: string | null | undefined) {
  if (!id) return null;
  const [c] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, id));
  return c ?? null;
}

/** Never in the past and never outside the sending window. */
async function due(at: Date): Promise<Date> {
  return inWindow(at.getTime() < Date.now() ? new Date() : at);
}

/** What a builder did: the task (null = it already existed), or why nothing was created. */
export type RuleResult = { task: Task | null; refKey: string; contactId?: string | null } | { skipped: string };
/** `draft: false` = level 1 «Только напомнить»: the task carries no ready text. */
export type BuildOpts = { draft?: boolean };
const withDraft = (o: BuildOpts | undefined, text: string | null) => (o?.draft === false ? null : text);

// ------------------------------------------------------------------ builders (legacy + engine)

export async function quoteFollowupTask(quoteId: string, cfg: Pick<RuleCfg, "offsetMin" | "text">, opts?: BuildOpts & { contactId?: string | null }): Promise<RuleResult> {
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!q) return { skipped: "КП не найдено" };
  if (q.status !== "sent") return { skipped: "КП уже не в статусе «Отправлено»" };
  const [order] = q.orderId ? await db().select().from(schema.orders).where(eq(schema.orders.id, q.orderId)) : [];
  const [deal] = q.dealId ? await db().select().from(schema.deals).where(eq(schema.deals.id, q.dealId)) : [];
  const contact = await contactOf(opts?.contactId ?? order?.contactId ?? deal?.contactId);
  if (!contact) return { skipped: "у КП нет клиента" };
  const business: Business = deal?.business ?? "homestory";
  const text = fillTemplate(localizedRuleText("quote_followup", cfg.text, contact.language), { имя: firstName(contact), номер: q.number });
  const refKey = `rule:quote_followup:${q.id}`;
  const task = await createAutoTask({
    refKey, title: `Уточнить по КП №${q.number}: ${contact.name}`.slice(0, 300),
    dueAt: await due(applyOffset(q.sentAt ?? new Date(), cfg.offsetMin)), business, contactId: contact.id,
    orderId: q.orderId, dealId: q.dealId, draft: withDraft(opts, text), channel: channelOf(contact),
  });
  return { task, refKey, contactId: contact.id };
}

export async function measureReminderTask(orderId: string, cfg: Pick<RuleCfg, "offsetMin" | "text">, now = new Date()): Promise<RuleResult> {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o) return { skipped: "заказ не найден" };
  if (o.stage !== "measure") return { skipped: "заказ уже не на этапе «Замер»" };
  if (!o.measureAt || o.measureAt.getTime() < now.getTime()) return { skipped: "нет будущей даты замера" };
  const contact = await contactOf(o.contactId);
  if (!contact) return { skipped: "у заказа нет клиента" };
  const title = fillTemplate(cfg.text, { имя: contact.name, дата: fmt(o.measureAt, "d MMMM, HH:mm"), номер: o.number, адрес: o.address });
  const refKey = `rule:measure_reminder:${o.id}:${o.measureAt.getTime()}`;
  const task = await createAutoTask({
    refKey, title: `${title}${o.address ? `, ${o.address}` : ""}`.slice(0, 300),
    dueAt: await due(applyOffset(o.measureAt, cfg.offsetMin)), business: "homestory", contactId: contact.id, orderId: o.id,
  });
  return { task, refKey, contactId: contact.id };
}

/** Automatic debt reminder after «Доставка» (+offset). */
export async function debtAfterDeliveryTask(orderId: string, cfg: Pick<RuleCfg, "offsetMin" | "text">, opts?: BuildOpts): Promise<RuleResult> {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o) return { skipped: "заказ не найден" };
  const debt = toCents(o.total) - toCents(o.paid);
  if (debt <= 0) return { skipped: "долга нет" };
  const contact = await contactOf(o.contactId);
  if (!contact) return { skipped: "у заказа нет клиента" };
  const text = fillTemplate(localizedRuleText("debt", cfg.text, contact.language), { имя: firstName(contact), номер: o.number, сумма: fmtMoney(debt) });
  const refKey = `rule:debt:${o.id}`;
  const task = await createAutoTask({
    refKey, title: `Напомнить об оплате: ${contact.name}, заказ №${o.number}`.slice(0, 300),
    dueAt: await due(applyOffset(o.deliveryAt ?? new Date(), cfg.offsetMin)), business: "homestory", contactId: contact.id, orderId: o.id,
    draft: withDraft(opts, text), channel: channelOf(contact),
  });
  return { task, refKey, contactId: contact.id };
}

export const debtReminderRefKey = (orderId: string, at = new Date()) => `rule:debt_reminder:${orderId}:${ymd(at)}`;

/** Manual «Напомнить» on /finance: one task per order and Riga day. Works even when the automatic `debt` rule is off. */
export async function manualDebtReminderTask(orderId: string, textOverride: string | null | undefined, cfg: Pick<RuleCfg, "text">, at = new Date()): Promise<RuleResult> {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o) return { skipped: "заказ не найден" };
  const debt = toCents(o.total) - toCents(o.paid);
  if (debt <= 0) return { skipped: "долга нет" };
  const contact = await contactOf(o.contactId);
  if (!contact) return { skipped: "у заказа нет клиента" };
  const text = textOverride?.trim() || fillTemplate(localizedRuleText("debt", cfg.text, contact.language), { имя: firstName(contact), номер: o.number, сумма: fmtMoney(debt) });
  const refKey = debtReminderRefKey(o.id, at);
  const task = await createAutoTask({
    refKey, title: `Напомнить о долге: ${contact.name}, заказ №${o.number}`.slice(0, 300),
    dueAt: await due(new Date()), business: "homestory", contactId: contact.id, orderId: o.id, draft: text, channel: channelOf(contact),
  });
  return { task, refKey, contactId: contact.id };
}

export async function noShowTask(bookingId: string, contactIdHint: string | null | undefined, cfg: Pick<RuleCfg, "offsetMin" | "text">, opts?: BuildOpts & { at?: Date }): Promise<RuleResult> {
  if (!(await getSetting("polar.noShowPolicy")).createTask) return { skipped: "в настройках Polar задача о неявке выключена" };
  const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, bookingId));
  if (b && b.status !== "no_show") return { skipped: "запись уже не в статусе «Не пришёл»" };
  const contact = await contactOf(contactIdHint ?? b?.contactId);
  if (!contact) return { skipped: "у записи нет клиента" };
  const text = fillTemplate(cfg.text, { имя: firstName(contact), дата: b ? fmt(b.startsAt, "d MMMM, HH:mm") : "" });
  const refKey = `rule:no_show:${bookingId}`;
  const task = await createAutoTask({
    refKey, title: `Написать ${contact.name}: не пришёл на запись`.slice(0, 300),
    dueAt: await due(applyOffset(opts?.at ?? new Date(), cfg.offsetMin)), business: "polar", contactId: contact.id,
    draft: withDraft(opts, text), channel: channelOf(contact),
  });
  return { task, refKey, contactId: contact.id };
}

/** Order paid in full → its debt task is done. Returns true when a task was closed. */
export async function closeDebtIfPaid(orderId: string | null | undefined): Promise<boolean> {
  if (!orderId) return false;
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId));
  return Boolean(o && toCents(o.total) - toCents(o.paid) <= 0 && (await completeByRefKey(`rule:debt:${o.id}`)));
}

/** A booking means the lead has been handled: its «ответить на заявку» task is no longer needed. */
export async function closeLeadTasks(contactId: string | null | undefined): Promise<string[]> {
  if (!contactId) return [];
  return closeOpenTasks(and(eq(schema.tasks.contactId, contactId), like(schema.tasks.refKey, "rule:new_lead:%"), sql`${schema.tasks.business} = 'polar'`));
}

/** Запись отменена / прошла / «не пришёл» / перенесена: её открытые «подтверждения» больше не нужны. keepRefKey — актуальное подтверждение (после переноса). */
export async function closeBookingConfirmTasks(bookingId: string, keepRefKey?: string | null): Promise<string[]> {
  const t = schema.tasks;
  return closeOpenTasks(and(like(t.refKey, `booking:${bookingId}:%`), keepRefKey ? sql`${t.refKey} <> ${keepRefKey}` : undefined));
}

/** Manual bookings (and moved ones): a ready confirmation text to send. A new startsAt gives a new refKey; the same time never duplicates. */
export async function bookingConfirmTask(bookingId: string, contactIdHint?: string | null): Promise<RuleResult> {
  const conf = await bookingConfirmation(bookingId);
  const contact = await contactOf(conf?.contactId ?? contactIdHint);
  if (!conf || !contact) return { skipped: "нет записи или клиента" };
  const [cur] = await db().select({ status: schema.bookings.status }).from(schema.bookings).where(eq(schema.bookings.id, bookingId));
  if (cur?.status !== "booked") return { skipped: "запись отменена или уже прошла" };
  await closeBookingConfirmTasks(bookingId, conf.refKey); // перенос: старое время больше не актуально
  const task = await createAutoTask({
    refKey: conf.refKey, title: `Отправить подтверждение записи: ${contact.name}, ${fmt(conf.startsAt, "d MMMM, HH:mm")}`.slice(0, 300),
    dueAt: await due(new Date()), business: "polar", contactId: contact.id, draft: conf.text, channel: channelOf(contact),
  });
  return { task, refKey: conf.refKey, contactId: contact.id };
}

// ------------------------------------------------------------------ legacy bus handlers

async function onQuoteSent(e: CrmEvents["quote_sent"]) {
  if (await legacySilenced("quote_followup")) return;
  const cfg = await rule("quote_followup");
  if (!cfg.enabled) return;
  await quoteFollowupTask(e.quoteId, cfg, { contactId: e.contactId });
}

async function onOrderStage(e: CrmEvents["order_stage"]) {
  if (e.to === "measure") {
    if (await legacySilenced("measure_reminder")) return;
    const cfg = await rule("measure_reminder");
    if (cfg.enabled) await measureReminderTask(e.orderId, cfg);
  } else if (e.to === "delivery") {
    if (await legacySilenced("debt")) return;
    const cfg = await rule("debt");
    if (cfg.enabled) await debtAfterDeliveryTask(e.orderId, cfg);
  }
}

async function onDebtReminder(e: CrmEvents["debt_reminder"]) {
  if (await legacySilenced("debt")) return;
  await manualDebtReminderTask(e.orderId, e.text, await rule("debt"));
}

async function onNoShow(e: CrmEvents["booking_no_show"]) {
  if (await legacySilenced("no_show")) return;
  const cfg = await rule("no_show");
  if (!cfg.enabled) return;
  // 0029: a no-show of an Altegio record while Altegio writes to the clients: no draft from the panel
  const { altegioOwnsMessage } = await import("../altegio/messages");
  if (await altegioOwnsMessage({ entity: { type: "booking", id: e.bookingId } })) return;
  await noShowTask(e.bookingId, e.contactId, cfg);
}

async function onPayment(e: CrmEvents["payment_recorded"]) {
  if (await legacySilenced("close_by_ref")) return;
  await closeDebtIfPaid(e.orderId);
}

async function onBookingCreated(e: CrmEvents["booking_created"]) {
  if (!(await legacySilenced("close_by_ref"))) await closeLeadTasks(e.contactId);
  if (!(await legacySilenced("booking_confirm"))) await bookingConfirmTask(e.bookingId, e.contactId);
}

const g = globalThis as unknown as { __gpRulesOff?: (() => void)[] };

/** Subscribe the rules to the event bus. Safe to call many times (HMR, several entry points). */
export function registerRules(): void {
  if (g.__gpRulesOff) return;
  const offs = [
    on("quote_sent", onQuoteSent),
    on("order_stage", onOrderStage),
    on("booking_no_show", onNoShow),
    on("debt_reminder", onDebtReminder),
    on("payment_recorded", onPayment),
    on("booking_created", onBookingCreated),
  ];
  g.__gpRulesOff = offs;
}

/** For tests. */
export function unregisterRules(): void {
  g.__gpRulesOff?.forEach((f) => f());
  g.__gpRulesOff = undefined;
}
