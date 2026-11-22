/**
 * `conv.enqueue` (M6-4 / M6-5; `08` §5.1, §5.4, §7.3; MARKETING-PLAN G.7). CRM stages become `conversion_events` (uniq kind + source_ref, a
 * stable `event_id`) and one `conversion_deliveries` row per eligible destination. Decisions at enqueue AND again right before sending:
 *   blocked_sensitive  a health / state word in the campaign, UTM or landing path, or a health field in the input — never sent;
 *   skipped_consent    neither `ad_matching` (contact) nor `ad_user_data` (touch);
 *   expired            Meta `event_time` older than 7 days (also for `physical_store`: the docs disagree 7 / 62, we take 7);
 *                      Google click older than 90 days, a correction older than 55 days;
 *   queued             otherwise; a lead waits `leadHoldMinutes` (anti-spam, `13` P1-19).
 * Minimal data (`08` §5.1 «слать мало»): Meta receives the events of leads attributed to Meta; Google only those with a gclid / wbraid / gbraid.
 * Lead Ads leads are not sent as `Lead` (Meta knows them); calls / manual / Altegio-only leads have no platform id and stay in the CRM.
 * Cancellations, no-shows and refunds are never sent.
 */
import { createHash } from "node:crypto";
import { and, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { ConversionDestination, ConversionEvent, ConversionKind, ConsentSnapshot, ConversionDeliveryStatus, LeadAttribution, Touchpoint } from "../db/schema/tracking";
import { loadFeatureFlags } from "../auth/flags";
import { decrypt } from "../crypto";
import { getSetting } from "../settings";
import { toCents } from "../money";
import { sendConsent } from "../tracking/consent";
import { leadOfContact } from "../tracking/resolve";
import { activeDestinations } from "./state";
import { sensitiveReason, type MetaActionSource, type MetaEventName } from "./serialize";

export const META_MAX_AGE_DAYS = 7;
export const GOOGLE_CLICK_DAYS = 90;
export const GOOGLE_ECL_DAYS = 63;
export const GOOGLE_ADJUST_DAYS = 55;
/** A stage (booking, payment) inherits the latest lead of the contact within this window. */
export const STAGE_WINDOW_DAYS = 120;

export const stableEventId = (kind: string, sourceRef: string) => createHash("sha256").update(`${kind}:${sourceRef}`).digest("hex").slice(0, 32);

// ------------------------------------------------------------------ mapping (`08` §5.1 table, §5.4)

const MESSAGING = new Set(["wa", "ig_dm"]);
const DEFAULT_META: Record<Business, Partial<Record<ConversionKind, MetaEventName>>> = {
  polar: { lead: "Lead", booked: "Schedule", attended: "Purchase" },
  homestory: { lead: "Lead", qualified: "Schedule", paid: "Purchase" },
};

export type MetaPlan = { destination: "meta_capi" | "meta_capi_msg"; eventName: MetaEventName; actionSource: MetaActionSource };

export function metaPlan(business: Business, kind: ConversionKind, lead: Pick<LeadAttribution, "leadKind" | "platform">, actions: Record<string, string>): MetaPlan | null {
  if (lead.platform !== "meta") return null;
  const configured = actions[kind];
  if (configured === "off") return null;
  let name = (configured as MetaEventName | undefined) ?? DEFAULT_META[business][kind];
  if (!name) return null;
  const msg = MESSAGING.has(lead.leadKind);
  if (kind === "lead") {
    if (lead.leadKind === "meta_lead") return null; // Meta has the lead itself
    if (msg) return { destination: "meta_capi_msg", eventName: "LeadSubmitted", actionSource: "business_messaging" };
    if (lead.leadKind === "form" || lead.leadKind === "book") return { destination: "meta_capi", eventName: name, actionSource: "website" };
    return null; // call / manual / altegio: no browser, no platform id
  }
  if (msg) {
    if (name === "Schedule") name = "QualifiedLead";
    return { destination: "meta_capi_msg", eventName: name, actionSource: "business_messaging" };
  }
  if (kind === "attended") return { destination: "meta_capi", eventName: name, actionSource: "physical_store" };
  return { destination: "meta_capi", eventName: name, actionSource: "system_generated" };
}

export function googleActionId(kind: ConversionKind, actions: Record<string, string>): string | null {
  const v = actions[kind];
  return v && v !== "off" && /^\d+$/.test(v) ? v : null;
}

// ------------------------------------------------------------------ context of one event (read at enqueue and at send)

export type EventContext = {
  lead: LeadAttribution | null;
  touch: Touchpoint | null;
  /** Touch with a Google click id (may differ from the last paid touch). */
  clickTouch: Touchpoint | null;
  contact: { email: string | null; phone: string | null; birthday?: string | null } | null;
  consent: ConsentSnapshot | null;
};

export async function loadContext(ev: Pick<ConversionEvent, "contactId" | "leadAttributionId">): Promise<EventContext> {
  const [lead] = ev.leadAttributionId ? await db().select().from(schema.leadAttribution).where(eq(schema.leadAttribution.id, ev.leadAttributionId)) : [];
  const ids = [lead?.lastTouchId, lead?.firstTouchId].filter((x): x is string => !!x);
  const touches = ids.length ? await db().select().from(schema.touchpoints).where(inArray(schema.touchpoints.id, ids)) : [];
  const touch = touches.find((t) => t.id === lead?.lastTouchId) ?? null;
  const clickTouch = [touch, ...touches].find((t) => t && (t.clickIds.gclid || t.clickIds.wbraid || t.clickIds.gbraid)) ?? null;
  const [c] = ev.contactId ? await db().select({ email: schema.contacts.email, phone: schema.contacts.phone, birthday: schema.contacts.birthday }).from(schema.contacts).where(eq(schema.contacts.id, ev.contactId)) : [];
  return { lead: lead ?? null, touch, clickTouch, contact: c ?? null, consent: touch?.consentSnapshot ?? null };
}

/** ip / user agent of the touch (decrypted for one send; the column is wiped after 7 days). */
export function ipUa(t: Touchpoint | null): { ip: string | null; ua: string | null } {
  if (!t?.ipEnc) return { ip: null, ua: null };
  try { const j = JSON.parse(decrypt(t.ipEnc)) as { ip?: string; ua?: string | null }; return { ip: j.ip ?? null, ua: j.ua ?? null }; } catch { return { ip: null, ua: null }; }
}

export type Decision = { status: ConversionDeliveryStatus; reason: string | null };

/** `11` §4.3 п.10: no data of minors leaves the panel. A known birthday under 18 at the moment of the event blocks it. */
export function isMinorAt(birthday: string | null | undefined, at: Date): boolean {
  if (!birthday || !/^\d{4}-\d{2}-\d{2}/.test(birthday)) return false;
  const [y, m, d] = birthday.slice(0, 10).split("-").map(Number);
  const adult = Date.UTC(y + 18, m - 1, d);
  return at.getTime() < adult;
}

/** The checks that do not need the network; run at enqueue and right before sending. */
export async function decide(ev: Pick<ConversionEvent, "kind" | "occurredAt" | "contactId">, platform: "meta" | "google", ctx: EventContext, now: Date, o: { seq?: number; firstSentAt?: Date | null; extra?: Record<string, unknown> } = {}): Promise<Decision> {
  if (ctx.lead?.spam) return { status: "rejected", reason: "заявка помечена как спам" };
  if (isMinorAt(ctx.contact?.birthday, ev.occurredAt)) return { status: "blocked_sensitive", reason: "клиент несовершеннолетний: данные детей не передаются" };
  const sens = sensitiveReason({ utmCampaign: ctx.touch?.utmCampaign, landingPath: ctx.touch?.landingPath, extra: o.extra ?? null });
  if (sens) return { status: "blocked_sensitive", reason: sens };
  const c = await sendConsent(ev.contactId, ctx.consent);
  if (!c.allowed) return { status: "skipped_consent", reason: "нет согласия ad_matching / ad_user_data" };
  if (platform === "meta" && now.getTime() - ev.occurredAt.getTime() > META_MAX_AGE_DAYS * 86_400_000) return { status: "expired", reason: "событие старше 7 дней" };
  if (platform === "google") {
    const clickAt = ctx.clickTouch?.occurredAt;
    if (!clickAt) return { status: "rejected", reason: "нет gclid / wbraid / gbraid" };
    if (ev.occurredAt.getTime() - clickAt.getTime() > GOOGLE_CLICK_DAYS * 86_400_000) return { status: "expired", reason: "клик старше 90 дней" };
    if ((o.seq ?? 0) > 0 && o.firstSentAt && now.getTime() - o.firstSentAt.getTime() > GOOGLE_ADJUST_DAYS * 86_400_000) return { status: "expired", reason: "корректировка позже 55 дней" };
  }
  return { status: "queued", reason: null };
}

// ------------------------------------------------------------------ enqueue

export type EnqueueInput = {
  business: Business; kind: ConversionKind; sourceRef: string; contactId: string | null; occurredAt: Date; valueCents?: number | null;
  lead?: LeadAttribution | null;
};
export type EnqueueResult = { event: ConversionEvent | null; created: boolean; deliveries: { destination: string; status: ConversionDeliveryStatus; reason: string | null }[] };

export async function enqueueConversion(i: EnqueueInput, now = new Date()): Promise<EnqueueResult> {
  const lead = i.lead ?? (i.contactId ? await leadOfContact(i.contactId, i.business, i.occurredAt, STAGE_WINDOW_DAYS) : null);
  if (!lead) return { event: null, created: false, deliveries: [] }; // nothing ties the stage to an ad
  const E = schema.conversionEvents;
  const eventId = i.kind === "lead" ? lead.leadEventId : stableEventId(i.kind, i.sourceRef);
  const [ins] = await db().insert(E).values({
    business: i.business, contactId: i.contactId, leadAttributionId: lead.id, kind: i.kind, sourceRef: i.sourceRef,
    occurredAt: i.occurredAt, valueCents: i.valueCents ?? null, eventId,
  }).onConflictDoNothing().returning();
  if (!ins) { // duplicate: the same stage was enqueued before, no second delivery
    const [ex] = await db().select().from(E).where(and(eq(E.kind, i.kind), eq(E.sourceRef, i.sourceRef)));
    return { event: ex ?? null, created: false, deliveries: [] };
  }
  const flags = await loadFeatureFlags();
  const dests = await activeDestinations(i.business, flags);
  const out: EnqueueResult["deliveries"] = [];
  if (!dests.length) return { event: ins, created: true, deliveries: out };
  const ctx = await loadContext(ins);
  const hold = i.kind === "lead" ? (await getSetting("tracking")).leadHoldMinutes : 0;
  for (const d of dests) {
    const plan = planFor(d, i.business, i.kind, lead);
    if (!plan) continue;
    const dec = await decide(ins, d.platform, ctx, now);
    if (d.platform === "google" && dec.status === "rejected" && dec.reason?.startsWith("нет gclid")) continue; // not a Google lead at all
    await db().insert(schema.conversionDeliveries).values({
      conversionEventId: ins.id, destinationId: d.id, destination: plan, status: dec.status, reason: dec.reason,
      nextAttemptAt: new Date(Math.max(now.getTime(), lead.leadAt.getTime()) + hold * 60_000), validateOnly: d.mode === "test",
    }).onConflictDoNothing();
    out.push({ destination: plan, status: dec.status, reason: dec.reason });
  }
  return { event: ins, created: true, deliveries: out };
}

function planFor(d: ConversionDestination, business: Business, kind: ConversionKind, lead: LeadAttribution): "meta_capi" | "meta_capi_msg" | "google_dm" | null {
  if (d.platform === "meta") return metaPlan(business, kind, lead, d.actions)?.destination ?? null;
  return googleActionId(kind, d.actions) ? "google_dm" : null;
}

/** A Google correction (same `transactionId`, new value) within 55 days of the first upload. */
export async function enqueueCorrection(eventId: string, valueCents: number, now = new Date()): Promise<boolean> {
  const D = schema.conversionDeliveries;
  const rows = await db().select().from(D).where(and(eq(D.conversionEventId, eventId), eq(D.destination, "google_dm")));
  const first = rows.find((r) => r.seq === 0);
  if (!first || first.status !== "sent" || !first.sentAt) return false;
  if (now.getTime() - first.sentAt.getTime() > GOOGLE_ADJUST_DAYS * 86_400_000) return false;
  const seq = Math.max(...rows.map((r) => r.seq)) + 1;
  await db().insert(D).values({ conversionEventId: eventId, destinationId: first.destinationId, destination: "google_dm", seq, status: "queued", valueCents, validateOnly: first.validateOnly });
  return true;
}

// ------------------------------------------------------------------ the scan (job `conv.enqueue`, every 10 minutes)

/**
 * Stages of the last 8 days → events (idempotent by `(kind, source_ref)`): leads, Polar bookings (booked / attended), HomeStory measures
 * (orders with a measure date) and payments. Nothing happens unless a destination is active (the scan returns at once).
 */
export async function scanConversions(now = new Date()): Promise<{ created: number }> {
  const flags = await loadFeatureFlags();
  if (flags["conversions.meta"] !== true && flags["conversions.google"] !== true) return { created: 0 };
  const anyDest = await db().select({ id: schema.conversionDestinations.id }).from(schema.conversionDestinations).where(sql`${schema.conversionDestinations.mode} <> 'off'`).limit(1);
  if (!anyDest.length) return { created: 0 };
  const since = new Date(now.getTime() - 8 * 86_400_000);
  let created = 0;
  const run = async (i: EnqueueInput) => { if ((await enqueueConversion(i, now)).created) created++; };
  const LA = schema.leadAttribution;
  for (const l of await db().select().from(LA).where(and(gte(LA.leadAt, since), eq(LA.spam, false)))) {
    await run({ business: l.business, kind: "lead", sourceRef: `lead:${l.id}`, contactId: l.contactId, occurredAt: l.leadAt, lead: l });
  }
  const B = schema.bookings;
  for (const b of await db().select().from(B).where(and(isNotNull(B.contactId), gte(B.syncedAt, since)))) {
    // 0029: the historic Altegio import (`raw.historic`) never becomes a conversion
    if ((b.raw as Record<string, unknown> | null)?.historic === true) continue;
    if (b.status === "booked" || b.status === "attended") await run({ business: "polar", kind: "booked", sourceRef: `booking:${b.id}`, contactId: b.contactId, occurredAt: b.createdAtSource ?? b.syncedAt });
    if (b.status === "attended" && b.startsAt.getTime() <= now.getTime()) await run({ business: "polar", kind: "attended", sourceRef: `booking:${b.id}`, contactId: b.contactId, occurredAt: b.startsAt, valueCents: toCents(b.amount) });
  }
  const O = schema.orders;
  for (const o of await db().select().from(O).where(and(isNotNull(O.measureAt), gte(O.createdAt, since)))) {
    if (o.contactId) await run({ business: "homestory", kind: "qualified", sourceRef: `order:${o.id}`, contactId: o.contactId, occurredAt: o.createdAt });
  }
  const P = schema.payments;
  for (const p of await db().select().from(P).where(and(eq(P.business, "homestory"), gte(P.paidAt, since), sql`${P.voidedAt} is null`))) {
    const cents = toCents(p.amount);
    if (cents > 0 && p.contactId) await run({ business: "homestory", kind: "paid", sourceRef: `payment:${p.id}`, contactId: p.contactId, occurredAt: p.paidAt, valueCents: cents });
  }
  return { created };
}
