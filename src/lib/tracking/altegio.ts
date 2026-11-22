/**
 * Altegio (M6-2, MARKETING-PLAN G.4, `08` §3). UTM does not travel into Altegio officially, so a Polar booking is tied to advertising
 * THROUGH THE CONTACT: the lead (form, message, call, Lead Ads) → contact → Altegio record with the same phone / e-mail within the lookback.
 * A new client's booking without any prior lead is its own lead with the honest «источник неизвестен» (or the «Откуда узнали?» answer).
 * `from_url` with a query (variant D, to be confirmed by the 1-hour test) adds a UTM-only touch (click ids need consent we do not have here).
 *
 * The `record` webhook: deduplicated by `X-Hook-Id`, may come out of order (`upsertAltegioRecord` ignores older `last_change_date`), no
 * replay (the 30-minute sync and the weekly 90-day reconcile stay). A record of another company id is refused.
 */
import { timingSafeEqual } from "node:crypto";
import { and, eq, gte, inArray, isNotNull, ne } from "drizzle-orm";
import { db, schema } from "../db";
import { env } from "../env";
import { upsertAltegioRecord, syncAltegio, type AltegioRecord } from "../sync";
import { altegioCompanyId } from "../altegio/creds";
import { captureFrom, hasSource } from "./capture";
import { recordTouch } from "./touch";
import { leadOfContact, lookbackOf, resolveLead } from "./resolve";

export type AltegioHook = { company_id?: number | string; resource?: string; resource_id?: number | string; status?: string; data?: AltegioRecord | Record<string, unknown> };

/** `Authorization: Bearer <token>` of Altegio, checked when `ALTEGIO_WEBHOOK_TOKEN` is set (in addition to the `?key=` of the URL). */
export function bearerOk(header: string | null): boolean {
  const t = env().ALTEGIO_WEBHOOK_TOKEN;
  if (!t) return true;
  const got = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const a = Buffer.from(got), b = Buffer.from(t);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class ForeignCompany extends Error { constructor() { super("foreign company"); this.name = "ForeignCompany"; } }

/** Process one webhook envelope. Returns the booking id handled (or null when the resource is not a record). */
export async function handleAltegioHook(p: AltegioHook): Promise<string | null> {
  const company = await altegioCompanyId();
  // M6 review: with a configured company a missing company id is foreign too (Altegio always sends it)
  if (company && (p.company_id === undefined || p.company_id === null || String(p.company_id) !== String(company))) throw new ForeignCompany();
  if (p.resource !== "record" || !p.data || typeof p.data !== "object") return null;
  const rec = { ...(p.data as AltegioRecord) };
  if (!rec.id && p.resource_id) rec.id = Number(p.resource_id);
  if (!rec.id || !rec.datetime) return null;
  if (p.status === "delete") rec.deleted = true;
  await upsertAltegioRecord(rec);
  await linkAltegioBookings({ ids: [String(rec.id)] });
  return String(rec.id);
}

/** UTM from the `from_url` of a record (no click ids: no consent on Altegio's page). */
export function fromUrlSource(fromUrl: unknown) {
  if (typeof fromUrl !== "string" || !fromUrl.includes("?")) return null;
  try {
    const u = new URL(fromUrl);
    const src = captureFrom(u.searchParams, { landing: u.pathname });
    return hasSource(src) ? src : null;
  } catch { return null; }
}

/** `tracking.link_altegio`: attach bookings to the leads of their contacts (after every sync / webhook). Idempotent. */
export async function linkAltegioBookings(o: { since?: Date; ids?: string[] } = {}): Promise<{ linked: number; newLeads: number }> {
  const B = schema.bookings;
  const conds = [isNotNull(B.contactId), ne(B.status, "cancelled")];
  if (o.ids?.length) conds.push(inArray(B.id, o.ids)); else conds.push(gte(B.syncedAt, o.since ?? new Date(Date.now() - 2 * 86_400_000)));
  const rows = await db().select().from(B).where(and(...conds));
  const lookback = await lookbackOf("polar");
  let linked = 0, newLeads = 0;
  for (const b of rows) {
    // 0029: records of the historic import are history, not new leads (nothing of them goes to the ad platforms either)
    if ((b.raw as Record<string, unknown>)?.historic === true) continue;
    const at = b.createdAtSource ?? b.startsAt;
    const src = fromUrlSource((b.raw as Record<string, unknown>)?.from_url);
    if (src) {
      await recordTouch(db(), { business: "polar", kind: "booking_click", contactId: b.contactId, occurredAt: at, consent: {}, dedupeKey: `altegio_from:${b.id}`, source: src }).catch(() => null);
    }
    const lead = await leadOfContact(b.contactId!, "polar", at, lookback);
    if (lead) {
      if (!lead.bookingId) { await db().update(schema.leadAttribution).set({ bookingId: b.id, updatedAt: new Date() }).where(eq(schema.leadAttribution.id, lead.id)); linked++; }
      continue;
    }
    // no lead before: only a NEW client's booking is a lead (a regular client's booking is not marketing)
    if (!b.isFirstVisit) continue;
    const [how] = await db().select({ source: schema.leadHowFound.source }).from(schema.leadHowFound).where(and(eq(schema.leadHowFound.entityType, "booking"), eq(schema.leadHowFound.entityId, b.id)));
    const r = await resolveLead(db(), { business: "polar", contactId: b.contactId!, leadKind: "altegio", sourceRef: `booking:${b.id}`, leadAt: at, bookingId: b.id, selfReported: how?.source ?? null });
    if (r.created) newLeads++;
  }
  return { linked, newLeads };
}

/** `altegio.reconcile.deep` (weekly): 90 days back, then the links. */
export async function reconcileAltegioDeep(): Promise<{ sync: unknown; link: { linked: number; newLeads: number } }> {
  const sync = await syncAltegio(90, 14);
  const link = await linkAltegioBookings({ since: new Date(Date.now() - 2 * 86_400_000) });
  return { sync, link };
}
