/**
 * Who sends the automatic messages to Polar clients (0029): «Altegio» or «панель» (`settings.polar.clientMessagesBy`, owner, on the Altegio card).
 *
 * While Altegio is connected and the setting is `altegio` (the default), Altegio itself sends reminders, confirmations, review requests and
 * win-back messages. Then the panel sends NO automatic message about a record of Altegio (`bookings.origin = 'altegio'`) and none to a client
 * that came from Altegio (`contacts.altegio_client_id`) — otherwise the client gets two. Manual messages of the staff are not affected.
 * The owner switches to `panel` on the day of the move; without a connection the panel always sends.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { altegioConfigured } from "./creds";

export type ClientMessagesBy = "altegio" | "panel";

/** Rules of the engine that write to a Polar client about a visit, a membership or a long pause (staff tasks are not here). */
export const ALTEGIO_OWNED_RULES = new Set([
  "polar.no_show", "polar.booking_confirm", "polar.reminder_24h", "polar.after_visit", "polar.winback",
  "polar.waiver_request", "polar.feedback", "polar.pass_expiring",
]);
/** Triggers of the old automations (`automations.trigger`) that look at Polar visits. */
export const ALTEGIO_OWNED_TRIGGERS = new Set(["booking_before", "visit_after", "inactive"]);

export async function clientMessagesBy(): Promise<ClientMessagesBy> {
  return (await getSetting("polar.clientMessagesBy")) === "panel" ? "panel" : "altegio";
}
export async function setClientMessagesBy(v: ClientMessagesBy): Promise<void> {
  await setSetting("polar.clientMessagesBy", v);
}

/** Altegio sends the automatic messages now: the setting says so AND Altegio is connected. */
export async function altegioSendsClientMessages(): Promise<boolean> {
  if ((await clientMessagesBy()) !== "altegio") return false;
  return altegioConfigured();
}

type Subject = { entity?: { type: string; id: string } | null; contactId?: string | null };

/**
 * Is this automatic message for Altegio to send (so the panel stays silent)? A booking decides by its origin (a booking made in the panel is
 * unknown to Altegio: the panel reminds); a contact, a pass or anything else decides by the client: a client of Altegio is Altegio's.
 */
export async function altegioOwnsMessage(s: Subject, sends?: boolean): Promise<boolean> {
  if (!(sends ?? (await altegioSendsClientMessages()))) return false;
  const e = s.entity;
  if (e?.type === "booking") {
    const [b] = await db().select({ origin: schema.bookings.origin }).from(schema.bookings).where(eq(schema.bookings.id, e.id));
    if (b) return b.origin === "altegio";
  }
  let contactId = s.contactId ?? null;
  if (e?.type === "contact") contactId ??= e.id;
  if (e?.type === "pass") {
    const [p] = await db().select({ altegio: schema.passes.altegioAbonementId, contactId: schema.passes.contactId }).from(schema.passes).where(eq(schema.passes.id, e.id));
    if (p?.altegio) return true;
    contactId ??= p?.contactId ?? null;
  }
  if (!contactId) return false;
  const [c] = await db().select({ a: schema.contacts.altegioClientId }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  return Boolean(c?.a);
}
