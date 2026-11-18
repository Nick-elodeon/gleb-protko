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
