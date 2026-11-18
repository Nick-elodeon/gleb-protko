/**
 * Writing touches (G.1, `08` §7.1). Append-only, no personal data. What is kept depends on the consent snapshot (`consent.ts`):
 *   visitor id — ad_storage or analytics_storage granted;  click ids — ad_storage granted (or `keepClickIds`: the person ticked
 *   `ad_matching` on the form);  ip + user agent (encrypted JSON in `ip_enc`, ≤ 7 days, for CAPI) — ad_user_data granted or ad_matching.
 * A webhook touch carries `dedupeKey` (one touch per message / lead): a repeated delivery returns the existing row.
 */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { ConsentSnapshot, TouchKind, Touchpoint } from "../db/schema/tracking";
import { encrypt } from "../crypto";
import type { Tx } from "../mutate";
import type { CapturedSource } from "./capture";
import { adUserDataGranted, mayStoreClickIds, mayStoreVisitor } from "./consent";

export type TouchInput = {
  business: Business; kind: TouchKind; source: CapturedSource; consent: ConsentSnapshot;
  siteId?: string | null; visitorId?: string | null; contactId?: string | null; occurredAt?: Date;
  ip?: string | null; ua?: string | null; refCode?: string | null; eventId?: string | null; dedupeKey?: string | null;
  /** The person gave `ad_matching` together with this touch (form): click ids and ip may be kept. */
  keepClickIds?: boolean;
  /** Ids the platform itself put into a message / lead (CTWA, Lead Ads): always kept, they are not read from the device. */
  platformIds?: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const validVisitor = (v: unknown): string | null => (typeof v === "string" && UUID.test(v) ? v.toLowerCase() : null);
const IP = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f:]{3,45})$/i;

export function touchValues(i: TouchInput): typeof schema.touchpoints.$inferInsert {
  const clickOk = i.platformIds || i.keepClickIds || mayStoreClickIds(i.consent);
  const ipOk = Boolean(i.ip && IP.test(i.ip) && (i.keepClickIds || adUserDataGranted(i.consent)));
  const s = i.source;
  return {
    business: i.business, kind: i.kind, siteId: i.siteId ?? null,
    visitorId: mayStoreVisitor(i.consent) || i.keepClickIds ? validVisitor(i.visitorId) : null,
    contactId: i.contactId ?? null, occurredAt: i.occurredAt ?? new Date(),
    landingPath: s.landingPath, referrerHost: s.referrerHost,
    utmSource: s.utmSource ?? null, utmMedium: s.utmMedium ?? null, utmCampaign: s.utmCampaign ?? null, utmContent: s.utmContent ?? null, utmTerm: s.utmTerm ?? null, utmId: s.utmId ?? null,
    platform: s.platform, campaignId: s.campaignId, adsetId: s.adsetId, adId: s.adId,
    clickIds: clickOk ? s.clickIds : {}, namingOk: s.namingOk, consentSnapshot: i.consent,
    // ip + user agent for CAPI (`client_ip_address`, `client_user_agent` are required for website events), encrypted, ≤ 7 days
    ipEnc: ipOk ? encrypt(JSON.stringify({ ip: i.ip, ua: i.ua ? i.ua.slice(0, 400) : null })) : null,
    uaHash: i.ua ? createHash("sha256").update(i.ua.slice(0, 400)).digest("hex").slice(0, 32) : null,
    refCode: i.refCode ?? null, eventId: i.eventId ?? null, dedupeKey: i.dedupeKey ?? null,
  };
}

type Q = Tx | ReturnType<typeof db>;
export async function recordTouch(q: Q, i: TouchInput): Promise<Touchpoint> {
  const [row] = await q.insert(schema.touchpoints).values(touchValues(i)).onConflictDoNothing().returning();
  if (row) return row;
  if (i.dedupeKey) {
    const [dup] = await q.select().from(schema.touchpoints).where(eq(schema.touchpoints.dedupeKey, i.dedupeKey));
    if (dup) return dup;
  }
  throw new Error("touch not stored (conflict)");
}
