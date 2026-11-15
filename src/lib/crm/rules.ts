import { bookingConfirmation } from "./bookings";
import { and, eq, like, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Contact, Task } from "../db/schema";
import { getSetting } from "../settings";
import type { RuleKey } from "../settings-defaults";
import { addRigaDays, ymd } from "../time";
import { fmt } from "../format";
import { fmtMoney, toCents } from "../money";
import { on, type CrmEvents } from "./events";
import { createAutoTask, completeByRefKey, inWindow } from "./tasks";
import { fillTemplate } from "./constants";
import { localizedRuleText } from "./rule-texts";

/**
 * The five auto-task rules (settings.rules). Producers (orders, quotes, bookings, payments) only call `emit(event, payload)`;
 * these handlers turn the events into tasks. Every task has a refKey, so a repeated event never creates a second task.
 *
 *   quote_sent       -> quote_followup  (+3 days, «К отправке» draft)
 *   order_stage      -> measure_reminder (-24 h before the measurement), debt (+3 days after «Доставка»)
 *   debt_reminder    -> «Напомнить о долге»: task in «К отправке» (button on /finance)
 *   booking_no_show  -> no_show         (+30 min, «К отправке» draft)
 *   payment_recorded -> closes the debt task when the order is paid in full
 *   booking_created  -> closes open «new lead» tasks of this client
 * The «new_lead» rule runs in ingestInbound (first message of a dialog).
 *
 * Registered once per process: `registerRules()` is called from src/instrumentation.ts (web server) and from
 * ensureDefaultAutomations() (worker).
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
const channelOf = (c: Contact): Task["channel"] => (c.phone ? "whatsapp" : c.email ? "email" : null);

async function contactOf(id: string | null | undefined) {
  if (!id) return null;
  const [c] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, id));
  return c ?? null;
}

/** Never in the past and never outside the sending window. */
async function due(at: Date): Promise<Date> {
  return inWindow(at.getTime() < Date.now() ? new Date() : at);
}

async function onQuoteSent(e: CrmEvents["quote_sent"]) {
  const cfg = await rule("quote_followup");
  if (!cfg.enabled) return;
  const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, e.quoteId));
  if (!q) return;
  const [order] = q.orderId ? await db().select().from(schema.orders).where(eq(schema.orders.id, q.orderId)) : [];
  const [deal] = q.dealId ? await db().select().from(schema.deals).where(eq(schema.deals.id, q.dealId)) : [];
  const contact = await contactOf(e.contactId ?? order?.contactId ?? deal?.contactId);
  if (!contact) return;
  const business: Business = deal?.business ?? "homestory";
  const text = fillTemplate(localizedRuleText("quote_followup", cfg.text, contact.language), { имя: firstName(contact), номер: q.number });
  await createAutoTask({
    refKey: `rule:quote_followup:${q.id}`, title: `Уточнить по КП №${q.number}: ${contact.name}`.slice(0, 300),
    dueAt: await due(applyOffset(q.sentAt ?? new Date(), cfg.offsetMin)), business, contactId: contact.id,
    orderId: q.orderId, dealId: q.dealId, draft: text, channel: channelOf(contact),
  });
}

async function onOrderStage(e: CrmEvents["order_stage"]) {
  if (e.to === "measure") await measureReminder(e);
  else if (e.to === "delivery") await debtReminder(e);
}

async function measureReminder(e: CrmEvents["order_stage"]) {
  const cfg = await rule("measure_reminder");
  if (!cfg.enabled) return;
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, e.orderId));
  if (!o?.measureAt || o.measureAt.getTime() < Date.now()) return; // nothing to remind about without a future time
  const contact = await contactOf(o.contactId);
  if (!contact) return;
  const title = fillTemplate(cfg.text, { имя: contact.name, дата: fmt(o.measureAt, "d MMMM, HH:mm"), номер: o.number, адрес: o.address });
  await createAutoTask({
    refKey: `rule:measure_reminder:${o.id}:${o.measureAt.getTime()}`, title: `${title}${o.address ? `, ${o.address}` : ""}`.slice(0, 300),
    dueAt: await due(applyOffset(o.measureAt, cfg.offsetMin)), business: "homestory", contactId: contact.id, orderId: o.id,
  });
}

async function debtReminder(e: CrmEvents["order_stage"]) {
  const cfg = await rule("debt");
  if (!cfg.enabled) return;
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, e.orderId));
  if (!o) return;
  const debt = toCents(o.total) - toCents(o.paid);
  if (debt <= 0) return;
  const contact = await contactOf(o.contactId);
  if (!contact) return;
  const text = fillTemplate(localizedRuleText("debt", cfg.text, contact.language), { имя: firstName(contact), номер: o.number, сумма: fmtMoney(debt) });
  await createAutoTask({
    refKey: `rule:debt:${o.id}`, title: `Напомнить об оплате: ${contact.name}, заказ №${o.number}`.slice(0, 300),
    dueAt: await due(applyOffset(o.deliveryAt ?? new Date(), cfg.offsetMin)), business: "homestory", contactId: contact.id, orderId: o.id,
    draft: text, channel: channelOf(contact),
  });
}

/** Manual «Напомнить» on /finance: one task per order and Riga day (a second click the same day never duplicates). Works even when the automatic `debt` rule is off. */
async function onDebtReminder(e: CrmEvents["debt_reminder"]) {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, e.orderId));
  if (!o) return;
  const debt = toCents(o.total) - toCents(o.paid);
  if (debt <= 0) return;
  const contact = await contactOf(o.contactId);
  if (!contact) return;
  const cfg = await rule("debt");
  const text = e.text?.trim() || fillTemplate(localizedRuleText("debt", cfg.text, contact.language), { имя: firstName(contact), номер: o.number, сумма: fmtMoney(debt) });
  await createAutoTask({
    refKey: debtReminderRefKey(o.id), title: `Напомнить о долге: ${contact.name}, заказ №${o.number}`.slice(0, 300),
    dueAt: await due(new Date()), business: "homestory", contactId: contact.id, orderId: o.id, draft: text, channel: channelOf(contact),
  });
}

export const debtReminderRefKey = (orderId: string, at = new Date()) => `rule:debt_reminder:${orderId}:${ymd(at)}`;

async function onNoShow(e: CrmEvents["booking_no_show"]) {
  const cfg = await rule("no_show");
  if (!cfg.enabled || !(await getSetting("polar.noShowPolicy")).createTask) return;
  const [b] = await db().select().from(schema.bookings).where(eq(schema.bookings.id, e.bookingId));
  const contact = await contactOf(e.contactId ?? b?.contactId);
  if (!contact) return;
  const text = fillTemplate(cfg.text, { имя: firstName(contact), дата: b ? fmt(b.startsAt, "d MMMM, HH:mm") : "" });
  await createAutoTask({
    refKey: `rule:no_show:${e.bookingId}`, title: `Написать ${contact.name}: не пришёл на запись`.slice(0, 300),
    dueAt: await due(applyOffset(new Date(), cfg.offsetMin)), business: "polar", contactId: contact.id, draft: text, channel: channelOf(contact),
  });
}

async function onPayment(e: CrmEvents["payment_recorded"]) {
  if (!e.orderId) return;
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, e.orderId));
  if (o && toCents(o.total) - toCents(o.paid) <= 0) await completeByRefKey(`rule:debt:${o.id}`);
}

async function onBookingCreated(e: CrmEvents["booking_created"]) {
  if (!e.contactId) return;
  // A booking means the lead has been handled: its «ответить на заявку» task is no longer needed.
  await db().update(schema.tasks).set({ done: true, doneAt: new Date() })
    .where(and(eq(schema.tasks.contactId, e.contactId), eq(schema.tasks.done, false), like(schema.tasks.refKey, "rule:new_lead:%"), sql`${schema.tasks.business} = 'polar'`));
  // Manual bookings (and moved ones): a ready confirmation text to send. A new startsAt gives a new refKey; the same time never duplicates.
  const conf = await bookingConfirmation(e.bookingId);
  const contact = await contactOf(conf?.contactId ?? e.contactId);
  if (!conf || !contact) return;
  await createAutoTask({
    refKey: conf.refKey, title: `Отправить подтверждение записи: ${contact.name}`.slice(0, 300),
    dueAt: await due(new Date()), business: "polar", contactId: contact.id, draft: conf.text, channel: channelOf(contact),
  });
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

