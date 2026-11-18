/**
 * Lead attribution (`tracking.resolve_lead`, MARKETING-PLAN G.5, `08` §6.2). Priority of evidence:
 *   leadgen / ctwa_ad / ig_ctd_ad (deterministic) > click_id (high) > utm (medium) > referrer (low) > self_reported > inferred (low) > unknown.
 * Model for cabinets and cards: the LAST PAID touch inside the lookback (Polar 14, HomeStory 60 days) before `lead_at`; the first touch is
 * kept for the «Деньги» first-touch view. One person = one lead per 30 days (a second lead inside 30 days is not a new lead).
 * `chooseAttribution` is pure; `resolveLead` reads touches by contact and by linked visitors and upserts `lead_attribution` by `source_ref`.
 */
import { and, desc, eq, gte, inArray, lte, or } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { AttributionConfidence, AttributionMethod, LeadAttribution, LeadKind, Touchpoint, TouchPlatform } from "../db/schema/tracking";
import { getSetting } from "../settings";
import type { Tx } from "../mutate";
import { chipByKey } from "../marketing/attribution-normalize";
import { isPaid } from "./capture";

export const MODEL_VERSION = 1;
export const DEDUPE_DAYS = 30;
export const FIRST_TOUCH_DAYS = 90;

export type TouchLite = Pick<Touchpoint, "id" | "occurredAt" | "kind" | "platform" | "campaignId" | "adsetId" | "adId" | "clickIds" | "utmSource" | "utmMedium" | "utmCampaign" | "referrerHost">;
export type Attribution = {
  firstTouchId: string | null; lastTouchId: string | null; platform: TouchPlatform | "unknown";
  campaignId: string | null; adsetId: string | null; adId: string | null;
  method: AttributionMethod; confidence: AttributionConfidence; unattributedReason: string | null;
};

const RANK: Record<AttributionMethod, number> = { leadgen: 0, ctwa_ad: 0, ig_ctd_ad: 0, click_id: 1, utm: 2, referrer: 3, self_reported: 4, inferred: 5, unknown: 6 };
const CONF: Record<AttributionMethod, AttributionConfidence> = { leadgen: "deterministic", ctwa_ad: "deterministic", ig_ctd_ad: "deterministic", click_id: "high", utm: "medium", referrer: "low", self_reported: "self", inferred: "low", unknown: "none" };

/** What one touch proves on its own. */
export function touchMethod(t: TouchLite): AttributionMethod {
  if (t.kind === "meta_lead" && (t.clickIds.leadgen_id || t.adId)) return "leadgen";
  if (t.kind === "ctwa" && (t.clickIds.ctwa_clid || t.adId)) return "ctwa_ad";
  if (t.kind === "ig_dm" && t.adId) return "ig_ctd_ad";
  if (t.clickIds.gclid || t.clickIds.gbraid || t.clickIds.wbraid || t.clickIds.fbclid) return "click_id";
  if (t.utmSource && isPaid(t.platform)) return "utm";
  if (t.utmSource || t.referrerHost || t.platform === "organic") return "referrer";
  return "unknown";
}

/** Platform of a «Откуда узнали?» chip: only paid platforms count as advertising; the rest is organic / other. */
export function platformOfChip(key: string | null | undefined): TouchPlatform | "unknown" {
  const c = key ? chipByKey(key) : undefined;
  if (!c || c.source === "unknown") return "unknown";
  return c.source === "social" || c.source === "referral" || c.source === "site" || c.source === "offline" ? "organic" : c.source === "google" ? "organic" : "other";
}

export function chooseAttribution(touches: TouchLite[], leadAt: Date, lookbackDays: number, selfReported?: string | null): Attribution {
  const t0 = leadAt.getTime() - lookbackDays * 86_400_000, tEnd = leadAt.getTime() + 60_000; // a touch written in the same request may be a few ms later
  const inWindow = touches.filter((t) => t.occurredAt.getTime() >= t0 && t.occurredAt.getTime() <= tEnd);
  const firstFrom = leadAt.getTime() - FIRST_TOUCH_DAYS * 86_400_000;
  const withSource = touches.filter((t) => t.occurredAt.getTime() >= firstFrom && t.occurredAt.getTime() <= tEnd && touchMethod(t) !== "unknown").sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const first = withSource[0] ?? null;
  // best evidence, then the latest (last paid touch wins among equals)
  const ranked = inWindow.map((t) => ({ t, m: touchMethod(t) })).filter((x) => x.m !== "unknown")
    .sort((a, b) => RANK[a.m] - RANK[b.m] || Number(isPaid(b.t.platform)) - Number(isPaid(a.t.platform)) || b.t.occurredAt.getTime() - a.t.occurredAt.getTime());
  const best = ranked[0];
  if (best) {
    return {
      firstTouchId: first?.id ?? best.t.id, lastTouchId: best.t.id, platform: best.t.platform,
      campaignId: best.t.campaignId, adsetId: best.t.adsetId, adId: best.t.adId, method: best.m, confidence: CONF[best.m],
      unattributedReason: isPaid(best.t.platform) ? null : "no_paid_touch",
    };
  }
  if (selfReported && platformOfChip(selfReported) !== "unknown") {
    return { firstTouchId: first?.id ?? null, lastTouchId: null, platform: platformOfChip(selfReported), campaignId: null, adsetId: null, adId: null, method: "self_reported", confidence: "self", unattributedReason: "self_reported_only" };
  }
  const reason = touches.length === 0 ? "no_touch" : inWindow.length === 0 ? "outside_lookback" : "no_source";
  return { firstTouchId: first?.id ?? null, lastTouchId: null, platform: "unknown", campaignId: null, adsetId: null, adId: null, method: "unknown", confidence: "none", unattributedReason: reason };
}

/** A lead is «attributed» for the funnel when a paid platform and a campaign (or a deterministic ad) are known. */
export const isAttributed = (a: Pick<LeadAttribution, "platform" | "method">) => isPaid(a.platform) && a.method !== "self_reported" && a.method !== "unknown";

export async function lookbackOf(business: Business): Promise<number> {
  const t = await getSetting("tracking");
  return business === "polar" ? t.lookbackPolar : t.lookbackHomestory;
}

type Q = Tx | ReturnType<typeof db>;

export type ResolveInput = {
  business: Business; contactId: string; leadKind: LeadKind; sourceRef: string; leadAt: Date;
  dealId?: string | null; orderId?: string | null; bookingId?: string | null;
  /** Visitors seen with this lead (form): linked to the contact before reading the touches. */
  visitorIds?: string[];
  /** Pixel / form event id: becomes `lead_event_id` (same id in Pixel and CAPI). */
  leadEventId?: string | null;
  selfReported?: string | null;
  spam?: boolean;
};
export type ResolveResult = { row: LeadAttribution; created: boolean; duplicateOf: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveLead(q: Q, i: ResolveInput): Promise<ResolveResult> {
  const LA = schema.leadAttribution;
  const [same] = await q.select().from(LA).where(eq(LA.sourceRef, i.sourceRef));
  // one person = one lead per 30 days: a second request inside the window is the same lead (no second CPL)
  if (!same) {
    const [recent] = await q.select().from(LA).where(and(eq(LA.contactId, i.contactId), eq(LA.business, i.business), eq(LA.spam, false),
      gte(LA.leadAt, new Date(i.leadAt.getTime() - DEDUPE_DAYS * 86_400_000)), lte(LA.leadAt, i.leadAt))).orderBy(desc(LA.leadAt)).limit(1);
    if (recent) return { row: recent, created: false, duplicateOf: recent.id };
  }
  for (const v of i.visitorIds ?? []) {
    await q.insert(schema.visitorLinks).values({ visitorId: v, contactId: i.contactId, via: "form" }).onConflictDoNothing();
  }
  const visitors = (await q.select({ v: schema.visitorLinks.visitorId }).from(schema.visitorLinks).where(eq(schema.visitorLinks.contactId, i.contactId))).map((r) => r.v);
  const T = schema.touchpoints;
  const from = new Date(i.leadAt.getTime() - Math.max(FIRST_TOUCH_DAYS, await lookbackOf(i.business)) * 86_400_000);
  const touches = await q.select().from(T).where(and(
    eq(T.business, i.business), gte(T.occurredAt, from), lte(T.occurredAt, new Date(i.leadAt.getTime() + 60_000)),
    visitors.length ? or(eq(T.contactId, i.contactId), inArray(T.visitorId, visitors)) : eq(T.contactId, i.contactId),
  ));
  const lookback = await lookbackOf(i.business);
  const a = chooseAttribution(touches, i.leadAt, lookback, i.selfReported ?? same?.selfReportedSource ?? null);
  const values = {
    business: i.business, contactId: i.contactId, dealId: i.dealId ?? same?.dealId ?? null, orderId: i.orderId ?? same?.orderId ?? null, bookingId: i.bookingId ?? same?.bookingId ?? null,
    leadKind: i.leadKind, sourceRef: i.sourceRef, leadAt: i.leadAt, ...a, lookbackDays: lookback, modelVersion: MODEL_VERSION,
    selfReportedSource: i.selfReported ?? same?.selfReportedSource ?? null, spam: i.spam ?? same?.spam ?? false, updatedAt: new Date(),
    ...(i.leadEventId && UUID.test(i.leadEventId) && !same ? { leadEventId: i.leadEventId } : {}),
  };
  if (same) {
    const [row] = await q.update(LA).set(values).where(eq(LA.id, same.id)).returning();
    return { row, created: false, duplicateOf: null };
  }
  const [row] = await q.insert(LA).values(values).onConflictDoUpdate({ target: LA.sourceRef, set: values }).returning();
  return { row, created: true, duplicateOf: null };
}

/** The latest non-spam lead of a contact before a moment, within the business lookback ×N (stages inherit it). */
export async function leadOfContact(contactId: string, business: Business, before: Date, windowDays: number): Promise<LeadAttribution | null> {
  const LA = schema.leadAttribution;
  const [r] = await db().select().from(LA).where(and(eq(LA.contactId, contactId), eq(LA.business, business), eq(LA.spam, false),
    lte(LA.leadAt, before), gte(LA.leadAt, new Date(before.getTime() - windowDays * 86_400_000)))).orderBy(desc(LA.leadAt)).limit(1);
  return r ?? null;
}

/** Mark a lead as spam / not spam, or set «Откуда узнали?» (re-resolves). Used by the «Разметить» queue. */
export async function markLead(q: Q, id: string, patch: { spam?: boolean; selfReported?: string | null }): Promise<LeadAttribution> {
  const LA = schema.leadAttribution;
  const [cur] = await q.select().from(LA).where(eq(LA.id, id));
  if (!cur) throw new Error("lead not found");
  if (patch.selfReported !== undefined) {
    const r = await resolveLead(q, { business: cur.business, contactId: cur.contactId, leadKind: cur.leadKind, sourceRef: cur.sourceRef, leadAt: cur.leadAt, selfReported: patch.selfReported, spam: patch.spam ?? cur.spam });
    if (patch.selfReported === null) await q.update(LA).set({ selfReportedSource: null }).where(eq(LA.id, id));
    return r.row;
  }
  const [row] = await q.update(LA).set({ spam: patch.spam ?? cur.spam, updatedAt: new Date() }).where(eq(LA.id, id)).returning();
  return row;
}

