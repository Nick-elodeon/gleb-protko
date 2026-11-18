/**
 * Minimal `tracking.health` (M0-10 / M1-5, `13` P1-7): can the panel believe «0 заявок»? Until touchpoints exist (M6) the proxy is
 * the CRM itself: the share of new deals of the business that carry an ad source (`deals.source = meta_lead`, or a filled `campaign`).
 * A Lead Ads form is deterministic (the form id is the proof), the rest is only as good as the site and the manual «Откуда узнали?».
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { TZ } from "../time";
import { dayShift } from "../marketing/period";

export type HealthLevel = "green" | "yellow" | "red" | "unknown";
export type TrackingHealth = {
  business: Business; from: string; to: string;
  leads: number; withSource: number; deterministic: number; share: number | null; level: HealthLevel;
};

/** Below this volume the health is «unknown»: no conclusion either way. */
export const HEALTH_MIN_LEADS = 5;
export const HEALTH_GREEN = 0.7;
export const HEALTH_YELLOW = 0.4;

export function healthLevel(leads: number, withSource: number): HealthLevel {
  if (leads < HEALTH_MIN_LEADS) return "unknown";
  const s = withSource / leads;
  return s >= HEALTH_GREEN ? "green" : s >= HEALTH_YELLOW ? "yellow" : "red";
}

const dayStart = (d: string) => fromZonedTime(`${d}T00:00:00`, TZ);

export async function trackingHealth(business: Business, from: string, to: string): Promise<TrackingHealth> {
  const D = schema.deals;
  const [r] = await db().select({
    leads: sql<number>`count(*)::int`,
    withSource: sql<number>`count(*) filter (where ${D.source} = 'meta_lead' or ${D.campaign} is not null)::int`,
    deterministic: sql<number>`count(*) filter (where ${D.source} = 'meta_lead')::int`,
  }).from(D).where(and(eq(D.business, business), gte(D.createdAt, dayStart(from)), lt(D.createdAt, dayStart(dayShift(to, 1)))));
  const leads = r?.leads ?? 0, withSource = r?.withSource ?? 0;
  return { business, from, to, leads, withSource, deterministic: r?.deterministic ?? 0, share: leads ? withSource / leads : null, level: healthLevel(leads, withSource) };
}

/** G13 on a synced UTM template: `null` = the template is not known (nothing to check yet). */
export function utmTemplateOk(template: string | null | undefined): boolean | null {
  if (template == null) return null;
  return /utm_campaign=|gp_c=/.test(template) || /utm_source=/.test(template) && /utm_medium=/.test(template);
}

// ------------------------------------------------------------------ M6-6: `tracking.health` on touches and the attribution journal

export type TrackingHealthV2 = {
  business: Business; from: string; to: string;
  leads: number; withTouch: number; unattributed: number; unattributedShare: number | null;
  touches: number; consentDenied: number; consentDeniedShare: number | null;
  rejectedDeliveries: number; unknownDeliveries: number; level: HealthLevel;
};

/** Share of leads with any touch, of leads without a source, of touches without consent, and failed deliveries (`08` §7.3). */
export async function trackingHealthV2(business: Business, from: string, to: string): Promise<TrackingHealthV2> {
  const LA = schema.leadAttribution, T = schema.touchpoints, D = schema.conversionDeliveries, E = schema.conversionEvents;
  const a = dayStart(from), b = dayStart(dayShift(to, 1));
  const [l] = await db().select({
    leads: sql<number>`count(*)::int`,
    withTouch: sql<number>`count(*) filter (where ${LA.lastTouchId} is not null or ${LA.firstTouchId} is not null)::int`,
    unattributed: sql<number>`count(*) filter (where ${LA.method} = 'unknown')::int`,
  }).from(LA).where(and(eq(LA.business, business), eq(LA.spam, false), gte(LA.leadAt, a), lt(LA.leadAt, b)));
  const [t] = await db().select({
    n: sql<number>`count(*)::int`,
    denied: sql<number>`count(*) filter (where ${T.siteId} is not null and coalesce(${T.consentSnapshot}->>'ad_storage', 'denied') <> 'granted' and coalesce(${T.consentSnapshot}->>'analytics_storage', 'denied') <> 'granted' and coalesce(${T.consentSnapshot}->>'ad_user_data', 'denied') <> 'granted')::int`,
  }).from(T).where(and(eq(T.business, business), gte(T.occurredAt, a), lt(T.occurredAt, b)));
  const [d] = await db().select({
    rejected: sql<number>`count(*) filter (where ${D.status} = 'rejected')::int`, unknown: sql<number>`count(*) filter (where ${D.status} = 'unknown')::int`,
  }).from(D).innerJoin(E, eq(E.id, D.conversionEventId)).where(and(eq(E.business, business), gte(E.occurredAt, a), lt(E.occurredAt, b)));
  const leads = l?.leads ?? 0, unattributed = l?.unattributed ?? 0, touches = t?.n ?? 0, denied = t?.denied ?? 0;
  return {
    business, from, to, leads, withTouch: l?.withTouch ?? 0, unattributed, unattributedShare: leads ? unattributed / leads : null,
    touches, consentDenied: denied, consentDeniedShare: touches ? denied / touches : null,
    rejectedDeliveries: d?.rejected ?? 0, unknownDeliveries: d?.unknown ?? 0,
    // green = at least 70 % of the leads carry a source (the wave target, `13` P2-18)
    level: healthLevel(leads, leads - unattributed),
  };
}

/** Daily job: a red health (or deliveries in `unknown`) → Telegram type 6 to the owner, once a day per business. */
export async function jobTrackingHealth(now = new Date()): Promise<{ business: Business; level: HealthLevel; alerted: boolean }[]> {
  const { loadFeatureFlags } = await import("../auth/flags");
  if ((await loadFeatureFlags())["ads.attribution"] !== true) return [];
  const { ymd } = await import("../time");
  const today = ymd(now), from = dayShift(today, -14), to = dayShift(today, -1);
  const out: { business: Business; level: HealthLevel; alerted: boolean }[] = [];
  for (const business of ["polar", "homestory"] as Business[]) {
    const h = await trackingHealthV2(business, from, to);
    let alerted = false;
    if (h.level === "red" || h.unknownDeliveries > 0) {
      const { sendMarketing } = await import("../marketing/notify/send");
      const owners = await db().select().from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.role, "owner")));
      const lines = [
        h.level === "red" ? `Без источника ${Math.round((h.unattributedShare ?? 0) * 100)} % заявок за 14 дней (${h.unattributed} из ${h.leads}): проверьте форму сайта, вебхуки и «Откуда узнали?».` : "",
        h.unknownDeliveries ? `Конверсии в неизвестном состоянии: ${h.unknownDeliveries}. Повтор не делается автоматически — проверьте журнал отправки.` : "",
      ].filter(Boolean);
      const r = await sendMarketing({ kind: "mkt_connection", title: `${business === "polar" ? "Polar" : "HomeStory"}: сквозная аналитика`, body: lines.join("\n"), actions: [], href: `/ads/funnel?biz=${business}`, business, to: owners, dedupeKey: `mkt:tracking_health:${business}:${today}`, now });
      alerted = r.created.length > 0;
    }
    out.push({ business, level: h.level, alerted });
  }
  return out;
}
