/**
 * `tracking.prune` (nightly, `08` §7.1, `11` §4.3 п.11 / §9.2 п.5): ip + user agent of touches after 7 days; raw touches and visitor links
 * after 13 months; the conversion journal (events, deliveries, Lead Ads ids) after 24 months; calls after 13 months. `lead_attribution`
 * lives as long as the CRM record (erased with the contact, `data/erasure.ts`). Periods are settings (`tracking.retention`).
 */
import { and, inArray, isNotNull, lt } from "drizzle-orm";
import { db, schema } from "../db";
import { getSetting } from "../settings";

const monthsAgo = (now: Date, m: number) => { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() - m); return d; };

export async function pruneTracking(now = new Date()): Promise<Record<string, number>> {
  const r = (await getSetting("tracking")).retention;
  const T = schema.touchpoints;
  const ip = await db().update(T).set({ ipEnc: null }).where(and(isNotNull(T.ipEnc), lt(T.occurredAt, new Date(now.getTime() - r.ipDays * 86_400_000)))).returning({ id: T.id });
  const touches = await db().delete(T).where(lt(T.occurredAt, monthsAgo(now, r.touchMonths))).returning({ id: T.id });
  const links = await db().delete(schema.visitorLinks).where(lt(schema.visitorLinks.linkedAt, monthsAgo(now, r.touchMonths))).returning({ id: schema.visitorLinks.id });
  const oldEvents = (await db().select({ id: schema.conversionEvents.id }).from(schema.conversionEvents).where(lt(schema.conversionEvents.createdAt, monthsAgo(now, r.conversionMonths)))).map((x) => x.id);
  let deliveries = 0, events = 0;
  for (let i = 0; i < oldEvents.length; i += 500) {
    const chunk = oldEvents.slice(i, i + 500);
    deliveries += (await db().delete(schema.conversionDeliveries).where(inArray(schema.conversionDeliveries.conversionEventId, chunk)).returning({ id: schema.conversionDeliveries.id })).length;
    events += (await db().delete(schema.conversionEvents).where(inArray(schema.conversionEvents.id, chunk)).returning({ id: schema.conversionEvents.id })).length;
  }
  const leads = await db().delete(schema.metaLeads).where(lt(schema.metaLeads.receivedAt, monthsAgo(now, r.conversionMonths))).returning({ id: schema.metaLeads.leadgenId });
  const calls = await db().delete(schema.callEvents).where(lt(schema.callEvents.startedAt, monthsAgo(now, r.callMonths))).returning({ id: schema.callEvents.id });
  return { ipWiped: ip.length, touches: touches.length, visitorLinks: links.length, deliveries, events, metaLeads: leads.length, calls: calls.length };
}

/** Everything of one contact (erasure, Art. 17): visitor links, touches (by contact and by its visitors), attribution, conversions, calls, Lead Ads ids. */
export async function eraseTrackingOf(tx: Pick<ReturnType<typeof db>, "select" | "delete">, contactId: string): Promise<number> {
  const { eq, or } = await import("drizzle-orm");
  const visitors = (await tx.select({ v: schema.visitorLinks.visitorId }).from(schema.visitorLinks).where(eq(schema.visitorLinks.contactId, contactId))).map((x) => x.v);
  let n = 0;
  n += (await tx.delete(schema.visitorLinks).where(eq(schema.visitorLinks.contactId, contactId)).returning({ id: schema.visitorLinks.id })).length;
  n += (await tx.delete(schema.touchpoints).where(visitors.length ? or(eq(schema.touchpoints.contactId, contactId), inArray(schema.touchpoints.visitorId, visitors)) : eq(schema.touchpoints.contactId, contactId)).returning({ id: schema.touchpoints.id })).length;
  const evs = (await tx.select({ id: schema.conversionEvents.id }).from(schema.conversionEvents).where(eq(schema.conversionEvents.contactId, contactId))).map((x) => x.id);
  if (evs.length) n += (await tx.delete(schema.conversionDeliveries).where(inArray(schema.conversionDeliveries.conversionEventId, evs)).returning({ id: schema.conversionDeliveries.id })).length;
  n += (await tx.delete(schema.conversionEvents).where(eq(schema.conversionEvents.contactId, contactId)).returning({ id: schema.conversionEvents.id })).length;
  n += (await tx.delete(schema.leadAttribution).where(eq(schema.leadAttribution.contactId, contactId)).returning({ id: schema.leadAttribution.id })).length;
  n += (await tx.delete(schema.callEvents).where(eq(schema.callEvents.contactId, contactId)).returning({ id: schema.callEvents.id })).length;
  n += (await tx.delete(schema.metaLeads).where(eq(schema.metaLeads.contactId, contactId)).returning({ id: schema.metaLeads.leadgenId })).length;
  return n;
}
