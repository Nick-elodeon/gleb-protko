/**
 * Tracking sites (M6-1, `08` §2.4): a public `site_key` names the site; the browser origin must be one of its `allowed_origins` (CORS),
 * the site must be active, and the flag `tracking.sites` must be on. CORS only stops browsers: the rate limits by ip and by site key,
 * the honeypot and the minimum fill time (`13` P1-19) stop scripts. Managing sites is the owner's (`tracking.manage`), audited.
 */
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { TrackingSite } from "../db/schema/tracking";
import { HttpError, type Session } from "../auth";
import { assertCan } from "../auth/can";
import { loadFeatureFlags } from "../auth/flags";
import { mutate, withTx, userActor } from "../mutate";

export class TrackingRefused extends Error {
  constructor(message: string, public httpStatus: number) { super(message); this.name = "TrackingRefused"; }
}

/** `https://polar-recovery-club.com` (scheme + host + optional port), lower case; anything else is refused. */
export function normalizeOrigin(v: string): string | null {
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))) return null;
    if (u.username || u.password) return null;
    return `${u.protocol}//${u.host}`.toLowerCase();
  } catch { return null; }
}

export const newSiteKey = () => `gpk_${randomBytes(12).toString("base64url")}`;

/** The site of a request: flag on, key known, site active, origin allowed. Throws `TrackingRefused` (403 / 404 / 503). */
export async function siteForRequest(siteKey: unknown, origin: string | null): Promise<TrackingSite> {
  if ((await loadFeatureFlags())["tracking.sites"] !== true) throw new TrackingRefused("tracking disabled", 503);
  if (typeof siteKey !== "string" || !/^gpk_[A-Za-z0-9_-]{8,40}$/.test(siteKey)) throw new TrackingRefused("unknown site", 404);
  const [site] = await db().select().from(schema.trackingSites).where(eq(schema.trackingSites.siteKey, siteKey));
  if (!site || !site.active) throw new TrackingRefused("unknown site", 404);
  const o = origin ? normalizeOrigin(origin) : null;
  if (!o || !site.allowedOrigins.includes(o)) throw new TrackingRefused("origin not allowed", 403);
  return site;
}

/** Origins of all active sites (CORS preflight has no body, so the key is not known yet). */
export async function originAllowedAnywhere(origin: string | null): Promise<boolean> {
  const o = origin ? normalizeOrigin(origin) : null;
  if (!o) return false;
  const rows = await db().select({ origins: schema.trackingSites.allowedOrigins }).from(schema.trackingSites).where(eq(schema.trackingSites.active, true));
  return rows.some((r) => r.origins.includes(o));
}

/** CORS headers for an allowed origin (never `*`, never credentials). */
export function corsHeaders(origin: string | null, allowed: boolean): Record<string, string> {
  const base: Record<string, string> = { Vary: "Origin", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (!allowed || !origin) return base;
  return { ...base, "Access-Control-Allow-Origin": normalizeOrigin(origin) ?? "null", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "content-type", "Access-Control-Max-Age": "600" };
}

// ------------------------------------------------------------------ management (owner)

export type SiteInput = { business: Business; domain: string; origins: string[]; kind?: "site" | "altegio" | "panel_public"; gtmContainerId?: string | null; cmpVendor?: string | null };

export async function listSites(s: Session) {
  assertCan(s, "tracking.manage", {}, "Сайты трекинга настраивает только владелец.");
  return db().select().from(schema.trackingSites).orderBy(schema.trackingSites.business, schema.trackingSites.domain);
}

export async function createSite(s: Session, i: SiteInput): Promise<TrackingSite> {
  assertCan(s, "tracking.manage", {}, "Сайты трекинга настраивает только владелец.");
  const origins = [...new Set(i.origins.map(normalizeOrigin).filter((x): x is string => !!x))];
  if (!origins.length) throw new HttpError(422, "Укажите адрес сайта с https:// (например, https://polar-recovery-club.com).");
  const domain = i.domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9.-]{3,120}$/.test(domain)) throw new HttpError(422, "Домен сайта указан неверно.");
  return withTx(async (tx) => {
    const [row] = await tx.insert(schema.trackingSites).values({
      business: i.business, domain, kind: i.kind ?? "site", siteKey: newSiteKey(), allowedOrigins: origins,
      gtmContainerId: i.gtmContainerId?.trim().slice(0, 40) || null, cmpVendor: i.cmpVendor?.trim().slice(0, 60) || null, active: false, createdBy: s.userId,
    }).onConflictDoNothing().returning();
    if (!row) throw new HttpError(409, "Этот домен уже добавлен.");
    await mutate(tx, { entityType: "tracking_site", entityId: row.id, action: "create", actor: userActor(s.userId), changes: { domain: [null, domain], business: [null, i.business], origins: [null, origins] } });
    return row;
  });
}

/** Switch collection on / off. On is the owner's informed decision (legal package, CMP in place). */
export async function setSiteActive(s: Session, id: string, active: boolean): Promise<TrackingSite> {
  assertCan(s, "tracking.manage", {}, "Сайты трекинга включает только владелец.");
  return withTx(async (tx) => {
    const [before] = await tx.select().from(schema.trackingSites).where(eq(schema.trackingSites.id, id)).for("update");
    if (!before) throw new HttpError(404, "Сайт не найден.");
    const [row] = await tx.update(schema.trackingSites).set({ active, updatedAt: new Date() }).where(and(eq(schema.trackingSites.id, id))).returning();
    if (before.active !== active) await mutate(tx, { entityType: "tracking_site", entityId: id, action: "status", actor: userActor(s.userId), changes: { active: [before.active, active] } });
    return row;
  });
}
