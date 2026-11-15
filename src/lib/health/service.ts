/**
 * Health questionnaire service (D-46, Q10). Server only.
 *
* Reading answers (step-up, audit) lives in `./access.ts`: this file is DB-only and safe for the worker (no next/headers).
 * The AI gateway never gets anything from here (tests/w4c-ai-block.test.ts): this folder does not import `@/lib/ai`.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { addMonths } from "date-fns";
import { createHash } from "node:crypto";
import { db, schema } from "../db";
import type { Waiver, WaiverDecision, WaiverResult } from "../db/schema/consent";
import { encrypt } from "../crypto";
import { env } from "../env";
import { grantConsent } from "../consent/service";
import { createLink, type CreatedLink } from "../links/service";
import { emit, mutate, withTx, type Actor, type Tx } from "../mutate";
import { ymd } from "../time";
import { WAIVER_ITEM_IDS, WAIVER_VERSION, evaluateWaiver } from "./waiver-text";

export const WAIVER_VALID_MONTHS = 12;
/** Retention of details: months after the last visit (Q10). */
export const WAIVER_RETAIN_MONTHS = 12;

export type HealthBadge = "none" | "ok" | "review" | "blocked";
export type BadgeInfo = { badge: HealthBadge; validUntil: string | null; signedAt: Date | null; expired: boolean; waiverId: string | null; version: string | null; decision: WaiverDecision | null };

/** Same fingerprint scheme as the AI key (`k1:<8 hex>`), computed here so this folder stays free of `@/lib/ai`. */
export function currentKid(): string {
  const raw = env().ENCRYPTION_KEY ?? env().AUTH_SECRET;
  return `k1:${createHash("sha256").update(`kid:${raw}`).digest("hex").slice(0, 8)}`;
}

/** Badge of one waiver after the human decision: «допущен» / «нельзя» by the owner overrides the computed result. */
export function badgeOf(w: Pick<Waiver, "result" | "decision">): Exclude<HealthBadge, "none"> {
  if (w.decision === "allowed") return "ok";
  if (w.decision === "denied") return "blocked";
  return w.result === "ok" ? "ok" : w.result === "needs_review" ? "review" : "blocked";
}

export const BADGE_LABEL: Record<HealthBadge, string> = { none: "Анкеты нет", ok: "Анкета: допущен", review: "Анкета: нужно решить", blocked: "Анкета: нельзя" };

const NONE: BadgeInfo = { badge: "none", validUntil: null, signedAt: null, expired: false, waiverId: null, version: null, decision: null };

/** Badges of contacts on a date (default today, Riga). One query; contacts without any waiver are `none`. */
export async function healthBadges(contactIds: readonly string[], on: Date = new Date()): Promise<Map<string, BadgeInfo>> {
  const out = new Map<string, BadgeInfo>();
  const ids = [...new Set(contactIds.filter(Boolean))];
  if (!ids.length) return out;
  const rows = await db().select().from(schema.waivers).where(inArray(schema.waivers.contactId, ids)).orderBy(desc(schema.waivers.signedAt));
  const day = ymd(on);
  for (const w of rows) {
    if (out.has(w.contactId)) continue;
    const expired = w.validUntil < day;
    out.set(w.contactId, expired
      ? { ...NONE, expired: true, validUntil: w.validUntil, signedAt: w.signedAt, waiverId: w.id, version: w.version }
      : { badge: badgeOf(w), validUntil: w.validUntil, signedAt: w.signedAt, expired: false, waiverId: w.id, version: w.version, decision: w.decision });
  }
  return out;
}

export async function healthBadge(contactId: string, on?: Date): Promise<BadgeInfo> {
  return (await healthBadges([contactId], on)).get(contactId) ?? NONE;
}

// ------------------------------------------------------------------ signing

export type SignInput = {
  contactId: string;
  bookingId?: string | null;
  /** Items answered «yes» (ids from the questionnaire); empty = everything «no». */
  items: readonly string[];
  note?: string | null;
  signedName: string;
  ipHash: string;
  lang?: string;
  actor: Actor;
  now?: Date;
};

export class WaiverError extends Error {
  httpStatus = 422;
}

/** Store a signed questionnaire (inside the caller's transaction). Details are encrypted; the event carries only the result. */
export async function signWaiver(tx: Tx, i: SignInput): Promise<{ waiver: Waiver; result: WaiverResult }> {
  const now = i.now ?? new Date();
  const [contact] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, i.contactId));
  if (!contact) throw new WaiverError("Клиент не найден");
  const items = [...new Set(i.items.filter((x) => WAIVER_ITEM_IDS.includes(x)))];
  const note = (i.note ?? "").trim().slice(0, 500);
  const result = evaluateWaiver(items);
  const consent = await grantConsent(tx, i.contactId, {
    purpose: "health_data", channel: "web", source: "link", textVersion: `waiver:${WAIVER_VERSION}`, evidence: { ipHash: i.ipHash }, actor: i.actor,
  });
  const [waiver] = await tx.insert(schema.waivers).values({
    contactId: i.contactId, bookingId: i.bookingId ?? null, version: WAIVER_VERSION, lang: i.lang ?? "ru",
    flaggedItems: items.length || note ? encrypt(JSON.stringify({ items, ...(note ? { note } : {}) })) : null, kid: currentKid(),
    result, signedName: i.signedName.trim().slice(0, 120), signedAt: now, ipHash: i.ipHash, consentId: consent.record.id,
    validUntil: ymd(addMonths(now, WAIVER_VALID_MONTHS)),
  }).returning();
  // The audit row says only that a questionnaire was signed and what the badge level is — never what was answered.
  await mutate(tx, { entityType: "waiver", entityId: waiver.id, action: "create", actor: i.actor, changes: { result: [null, result], version: [null, WAIVER_VERSION] } });
  await tx.insert(schema.activities).values({ contactId: i.contactId, kind: "consent", text: "Анкета здоровья подписана", business: "polar", actor: "client_link" });
  await emit(tx, "waiver.signed", { data: { waiverId: waiver.id, result }, entity: { type: "contact", id: i.contactId }, business: "polar", actor: i.actor, dedupeKey: `waiver.signed:${waiver.id}` });
  return { waiver, result };
}

// ------------------------------------------------------------------ links

/** A fresh /w link (the token is returned once). Shown to the admin on screen or put into a message draft; never stored. */
export async function issueWaiverLink(tx: Tx, p: { contactId: string; bookingId?: string | null; ttlDays?: number; actor: Actor; now?: Date }): Promise<CreatedLink> {
  return createLink(tx, {
    purpose: "waiver", ref: p.bookingId ? { type: "booking", id: p.bookingId } : { type: "contact", id: p.contactId },
    contactId: p.contactId, business: "polar", lang: "ru", ttlDays: p.ttlDays, now: p.now, data: { version: WAIVER_VERSION },
  }, p.actor);
}

/** A waiver link of the contact that is still usable (not revoked, not expired, not yet signed). */
export async function liveWaiverLink(contactId: string, now = new Date()) {
  const L = schema.clientLinks;
  const [row] = await db().select({ id: L.id, expiresAt: L.expiresAt }).from(L).where(and(
    eq(L.contactId, contactId), eq(L.purpose, "waiver"), sql`${L.revokedAt} is null`, sql`${L.submits} = 0`,
    sql`(${L.expiresAt} is null or ${L.expiresAt} > ${now.toISOString()}::timestamptz)`,
  )).limit(1);
  return row ?? null;
}

// ------------------------------------------------------------------ retention

/**
 * Retention (Q10): details, signature name and ip hash are wiped 12 months after the last visit (or after signing, if the
 * person never came). The confirmation itself (version, result, dates) stays. Idempotent: purged rows are skipped.
 */
export async function dueWaiverIds(now = new Date()): Promise<string[]> {
  const W = schema.waivers;
  const due = await db().select({ id: W.id }).from(W).where(sql`${W.purgedAt} is null and (
    greatest(
      ${W.signedAt},
      coalesce((select max(b.starts_at) from bookings b where b.contact_id = ${W.contactId} and b.status = 'attended'), ${W.signedAt}),
      coalesce((select c.last_visit_at from contacts c where c.id = ${W.contactId}), ${W.signedAt})
    ) + interval '${sql.raw(String(WAIVER_RETAIN_MONTHS))} months') <= ${now.toISOString()}::timestamptz`);
  return due.map((d) => d.id);
}

export async function purgeDueWaivers(now = new Date()): Promise<string[]> {
  const W = schema.waivers;
  const done: string[] = [];
  for (const id of await dueWaiverIds(now)) {
    await withTx(async (tx) => {
      const [w] = await tx.update(W).set({ flaggedItems: null, reviewNoteEnc: null, signedName: null, ipHash: null, purgedAt: now })
        .where(and(eq(W.id, id), sql`${W.purgedAt} is null`)).returning({ id: W.id });
      if (!w) return;
      await mutate(tx, { entityType: "waiver", entityId: id, action: "delete", actor: { kind: "automation", id: "health.waiver_retention" }, changes: { details: ["stored", "purged"] } });
      done.push(id);
    });
  }
  return done;
}
