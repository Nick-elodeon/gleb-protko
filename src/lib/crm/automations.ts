import { and, eq, gte, lt, sql } from "drizzle-orm";
import { isOutboundPaused } from "../autopilot/pause";
import { db, schema } from "../db";
import type { Automation, Business, Contact } from "../db/schema";
import { ensureConversation, preferredConversation, sendMessage, logActivity } from "./service";
import { fillTemplate } from "./constants";
import { claim, unclaim } from "./claims";
import { channelConfigured } from "./channels";
import { createAutoTask, inWindow } from "./tasks";
import { registerRules } from "./rules";
import { fmt } from "../format";
import { legacySilenced, type LegacyKey } from "../engine/flags";

export const DEFAULT_AUTOMATIONS: Omit<typeof schema.automations.$inferInsert, "id">[] = [
  { business: "polar", key: "reminder_24h", name: "Напоминание о визите", trigger: "booking_before", param: "24", channel: "whatsapp",
    text: "{имя}, ждём вас {дата} в Polar, Jaunā iela 12, Piņķi. Возьмите полотенце и купальник. Перенести: {ссылка}" },
  { business: "polar", key: "after_visit", name: "Как самочувствие после визита", trigger: "visit_after", param: "3", channel: "whatsapp",
    text: "{имя}, спасибо за визит! Как самочувствие? Следующая запись: {ссылка}" },
  { business: "polar", key: "winback_30", name: "Возврат: 30 дней без визита", trigger: "inactive", param: "30", channel: "whatsapp",
    text: "{имя}, давно не виделись в Polar. На этой неделе есть свободные слоты: {ссылка}" },
  { business: "homestory", key: "lead_reply", name: "Ответ на новую заявку", trigger: "lead_new", param: "", channel: "whatsapp", enabled: false,
    text: "Здравствуйте, {имя}! Это HomeStory. Спасибо за заявку, дизайнер свяжется с вами сегодня до 18:00." },
  { business: "homestory", key: "clean_again", name: "Пора почистить шторы", trigger: "order_done_after", param: "330", channel: "whatsapp",
    text: "{имя}, прошёл почти год с химчистки ваших штор. Запишем забор? Для постоянных клиентов скидка 10%." },
];

const DEFAULT_BOOKING_URL = "https://prc.altegio.me/company/1359921/personal/select-services";

/** Booking link of Polar: from the brand kit (Settings), with the old constant only as a fallback. */
export async function bookingUrl() {
  const [b] = await db().select({ url: schema.brand.bookingUrl }).from(schema.brand).limit(1);
  return b?.url || DEFAULT_BOOKING_URL;
}

/** Called at worker start and by the settings pages. Also registers the auto-task rules on the event bus (idempotent). */
export async function ensureDefaultAutomations() {
  registerRules();
  for (const a of DEFAULT_AUTOMATIONS) await db().insert(schema.automations).values(a).onConflictDoNothing();
}

/** Messages go out only 09:00–20:00 Riga time. */
export function inSendingHours(d = new Date()) {
  const h = Number(fmt(d, "H"));
  return h >= 9 && h < 20;
}

const CONSENT: Record<string, string | undefined> = { whatsapp: "whatsapp", email: "email", telegram: "telegram", sms: "sms" };

export type Delivery = "sent" | "task" | false;
/**
 * How to deliver (engine levels): `auto` — send when the channel is connected, otherwise «Отправить вручную» (legacy behaviour,
 * level 4); `task` — always a «Отправить вручную» task with the ready text (levels 2–3); `remind` — a task without text (level 1).
 */
export type DeliverMode = "auto" | "task" | "remind";

/** Can this contact be reached on the channel at all (phone for WhatsApp, address for email, ...)? */
function hasAddress(c: Contact, channel: Automation["channel"]) {
  return channel === "whatsapp" ? Boolean(c.phone) : channel === "email" ? Boolean(c.email) : channel === "telegram" ? Boolean(c.telegramId) : channel === "instagram" ? Boolean(c.igUserId) : false;
}

/**
 * One automatic message to one contact for one object (`ref`).
 *  - channel connected: sent once (claim); a failed delivery is retried on the next run;
 *  - channel NOT connected: no send attempt, no failed message and no empty dialog; instead one «К отправке» task with the ready
 *    text (refKey = ref), so ten runs in a row still give exactly one task per (automation, object).
 */
export async function deliver(a: Automation, contact: Contact, ref: string, vars: Record<string, string>, marketing: boolean, mode: DeliverMode = "auto"): Promise<Delivery> {
  const biz = a.business as Business;
  // S14: the client asked not to be written to — no automatic message and no «Написать» task for a person either.
  if (contact.unsubscribedAt) return false;
  const real = marketing ? null : await preferredConversation(contact.id, biz);
  // Marketing goes only through the automation's own channel, and only with consent for it.
  const channel = marketing ? a.channel : real?.channel ?? a.channel;
  if (marketing && !(contact.consent as Record<string, string>)[CONSENT[channel] ?? "-"]) return false;
  const text = fillTemplate(a.text, { имя: contact.name.split(" ")[0], ...vars });
  // «Пауза всех исходящих» (2C): nothing is sent to the client, the text waits in «Отправить вручную».
  if (mode === "auto" && (await isOutboundPaused())) mode = "task";

  if (mode !== "auto" || !channelConfigured(biz, channel)) {
    if (!hasAddress(contact, channel) && !real) return false;
    const task = await createAutoTask({
      refKey: ref, title: `Написать ${contact.name}: ${a.name}`, dueAt: await inWindow(new Date()), business: biz,
      contactId: contact.id, draft: mode === "remind" ? null : text, channel,
    });
    if (!task) return false;
    await claim(ref); // if the channel gets connected later, this object is not messaged a second time
    return "task";
  }

  const conv = real ?? (await ensureConversation(contact, biz, a.channel));
  if (!conv) return false;
  if (!(await claim(ref))) return false; // another run already took it
  const r = await sendMessage(conv.id, text, { actor: "automation" });
  if (r.message.delivery === "failed") { await unclaim(ref); return false; } // retried on the next run
  await logActivity(contact.id, "automation", `Автосообщение «${a.name}»`, { business: a.business, ref, actor: "automation" });
  await db().update(schema.automations).set({ sent30d: sql`${schema.automations.sent30d} + 1` }).where(eq(schema.automations.id, a.id));
  return "sent";
}

/** Run every 15 minutes from the worker. Idempotent: each (automation, object) pair is sent once. */
export async function runAutomations(now = new Date()) {
  if (!inSendingHours(now)) return { skipped: "quiet hours" };
  const list = await db().select().from(schema.automations).where(eq(schema.automations.enabled, true));
  const BOOKING_URL = await bookingUrl();
  let sent = 0, tasks = 0;
  const count = (r: Delivery) => { if (r === "sent") sent++; else if (r === "task") tasks++; };
  // 0029: while Altegio sends the messages to Polar clients, its records and clients get nothing from here
  const { ALTEGIO_OWNED_TRIGGERS, altegioOwnsMessage, altegioSendsClientMessages } = await import("../altegio/messages");
  const altegioSends = await altegioSendsClientMessages();
  const ownedBy = async (a: Automation, s: { entity?: { type: string; id: string }; contactId?: string | null }) =>
    altegioSends && a.business === "polar" && ALTEGIO_OWNED_TRIGGERS.has(a.trigger) && (await altegioOwnsMessage(s, true));
  for (const a of list) {
    if (await legacySilenced(a.key as LegacyKey)) continue; // the engine owns this automation (sweep with an age limit)
    const p = Number(a.param) || 0;
    if (a.trigger === "booking_before") {
      const rows = await db().select({ b: schema.bookings, c: schema.contacts }).from(schema.bookings)
        .innerJoin(schema.contacts, eq(schema.contacts.id, schema.bookings.contactId))
        .where(and(eq(schema.bookings.status, "booked"), gte(schema.bookings.startsAt, new Date(now.getTime() + Math.max(1, p - 1) * 3600_000)), lt(schema.bookings.startsAt, new Date(now.getTime() + p * 3600_000))));
      for (const r of rows) { if (await ownedBy(a, { entity: { type: "booking", id: r.b.id } })) continue; count(await deliver(a, r.c, `auto:${a.key}:${r.b.id}`, { дата: fmt(r.b.startsAt, "d MMMM, HH:mm"), ссылка: BOOKING_URL }, false)); }
    } else if (a.trigger === "visit_after") {
      const rows = await db().select({ b: schema.bookings, c: schema.contacts }).from(schema.bookings)
        .innerJoin(schema.contacts, eq(schema.contacts.id, schema.bookings.contactId))
        .where(and(eq(schema.bookings.status, "attended"), lt(schema.bookings.startsAt, new Date(now.getTime() - p * 3600_000)), gte(schema.bookings.startsAt, new Date(now.getTime() - (p + 12) * 3600_000))));
      for (const r of rows) { if (await ownedBy(a, { entity: { type: "booking", id: r.b.id } })) continue; count(await deliver(a, r.c, `auto:${a.key}:${r.b.id}`, { ссылка: BOOKING_URL }, false)); }
    } else if (a.trigger === "inactive") {
      const rows = await db().select().from(schema.contacts).where(and(
        sql`${schema.contacts.businesses} @> '["polar"]'::jsonb`, gte(schema.contacts.visits, 2),
        lt(schema.contacts.lastVisitAt, new Date(now.getTime() - p * 86_400_000)),
        gte(schema.contacts.lastVisitAt, new Date(now.getTime() - (p + 30) * 86_400_000)),
      ));
      for (const c of rows) { if (await ownedBy(a, { contactId: c.id })) continue; count(await deliver(a, c, `auto:${a.key}:${c.id}:${c.lastVisitAt?.toISOString().slice(0, 10)}`, { ссылка: BOOKING_URL }, true)); }
    } else if (a.trigger === "order_done_after") {
      const rows = await db().select({ o: schema.orders, c: schema.contacts }).from(schema.orders)
        .innerJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId))
        .where(and(eq(schema.orders.stage, "done"), eq(schema.orders.kind, "cleaning"),
          lt(schema.orders.stageChangedAt, new Date(now.getTime() - p * 86_400_000)), gte(schema.orders.stageChangedAt, new Date(now.getTime() - (p + 30) * 86_400_000))));
      for (const r of rows) count(await deliver(a, r.c, `auto:${a.key}:${r.o.id}`, {}, true));
    }
  }
  return { sent, tasks };
}

/** New lead from an ad form or a first message: optional instant reply. */
export async function onNewLead(business: Business, contact: Contact) {
  const [a] = await db().select().from(schema.automations).where(and(eq(schema.automations.business, business), eq(schema.automations.trigger, "lead_new"), eq(schema.automations.enabled, true)));
  if (!a || (await legacySilenced(a.key as LegacyKey))) return false;
  return Boolean(await deliver(a, contact, `auto:${a.key}:${contact.id}`, {}, false));
}
