/**
 * Consent journal service (D-47). `consent_records` is append-only; the latest row per (contact, purpose) is the state.
 * `contacts.consent` (cache for segmentation, read by `crm/service.ts` and `crm/automations.ts`) is changed in the same
 * transaction for the marketing channels, so the legacy readers stay correct.
 *
 *   await withTx((tx) => grantConsent(tx, contactId, { purpose: "marketing_whatsapp", channel: "whatsapp", source: "staff", actor }));
 *   await withTx((tx) => revokeConsent(tx, contactId, { purpose: "marketing_whatsapp", source: "chat", actor }));
 *   await hasConsent(contactId, "marketing_email")
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { ConsentPurpose, ConsentRecord, ConsentSource } from "../db/schema/consent";
import { CONSENT_PURPOSES } from "../db/schema/consent";
import { mutate, type Actor, type Tx } from "../mutate";
import { cacheKey, isMarketingPurpose, MARKETING_PURPOSES } from "./purposes";

export type ConsentInput = {
  purpose: ConsentPurpose;
  channel?: string | null;
  source: ConsentSource;
  textVersion?: string | null;
  /** Quote / note / ip hash. Never health answers. */
  evidence?: Record<string, unknown>;
  actor: Actor;
};

export class ConsentError extends Error {
  httpStatus = 422;
}

type Q = Tx | ReturnType<typeof db>;

async function latest(q: Q, contactId: string, purpose: ConsentPurpose): Promise<ConsentRecord | undefined> {
  const [r] = await q.select().from(schema.consentRecords)
    .where(and(eq(schema.consentRecords.contactId, contactId), eq(schema.consentRecords.purpose, purpose)))
    .orderBy(desc(schema.consentRecords.createdAt)).limit(1);
  return r;
}

async function write(tx: Tx, contactId: string, status: "granted" | "withdrawn", i: ConsentInput): Promise<{ record: ConsentRecord; changed: boolean }> {
  if (!(CONSENT_PURPOSES as readonly string[]).includes(i.purpose)) throw new ConsentError(`Неизвестная цель согласия: ${i.purpose}`);
  const [contact] = await tx.select({ id: schema.contacts.id, consent: schema.contacts.consent }).from(schema.contacts).where(eq(schema.contacts.id, contactId)).for("update");
  if (!contact) throw new ConsentError("Клиент не найден: возможно, его удалили.");
  const prev = await latest(tx, contactId, i.purpose);
  const cache = contact.consent as Record<string, string>;
  const key = cacheKey(i.purpose);
  // Same state again: nothing to write (a cache that disagrees with the journal is still repaired).
  if (prev?.status === status) {
    if (key && status === "granted" && !cache[key]) await tx.update(schema.contacts).set({ consent: { ...cache, [key]: prev.createdAt.toISOString() } }).where(eq(schema.contacts.id, contactId));
    if (key && status === "withdrawn" && cache[key]) { const { [key]: _x, ...rest } = cache; await tx.update(schema.contacts).set({ consent: rest }).where(eq(schema.contacts.id, contactId)); }
    return { record: prev, changed: false };
  }
  // Strictly later than the previous row: two writes in one millisecond keep their order.
  const at = new Date(Math.max(Date.now(), (prev?.createdAt.getTime() ?? 0) + 1));
  const [record] = await tx.insert(schema.consentRecords).values({
    contactId, purpose: i.purpose, status, channel: i.channel ?? null, source: i.source, textVersion: i.textVersion ?? null,
    evidence: i.evidence ?? {}, actorId: i.actor.id ?? i.actor.kind, createdAt: at,
  }).returning();
  if (key) {
    const next = { ...cache };
    if (status === "granted") next[key] = at.toISOString(); else delete next[key];
    await tx.update(schema.contacts).set({ consent: next }).where(eq(schema.contacts.id, contactId));
  }
  await mutate(tx, {
    entityType: "contact", entityId: contactId, actor: i.actor,
    changes: { [`consent.${i.purpose}`]: [prev?.status ?? (key && cache[key] ? "granted" : null), status] },
  });
  await tx.insert(schema.activities).values({
    contactId, kind: "consent", text: `${status === "granted" ? "Согласие" : "Отзыв согласия"}: ${labelOf(i.purpose)}`,
    actor: i.actor.kind === "user" ? "staff" : i.actor.kind,
  });
  return { record, changed: true };
}

const labelOf = (p: ConsentPurpose) => (p.startsWith("marketing_") ? `рассылки (${p.slice(10)})` : ({
  data_processing: "обработка данных", health_data: "анкета здоровья", photo_work: "фото работы", photo_portfolio: "фото в портфолио",
  photo_social: "публикация фото", ai_processing: "обработка ИИ", photo_organic: "фото в соцсетях", photo_paid_ads: "фото в платной рекламе", ad_matching: "передача данных рекламным платформам",
} as Record<string, string>)[p] ?? p);

export const grantConsent = (tx: Tx, contactId: string, i: ConsentInput) => write(tx, contactId, "granted", i);
export const revokeConsent = (tx: Tx, contactId: string, i: ConsentInput) => write(tx, contactId, "withdrawn", i);

/** STOP: withdraw every marketing purpose that is on (journal or legacy cache). Service messages are not affected. */
export async function revokeAllMarketing(tx: Tx, contactId: string, i: Omit<ConsentInput, "purpose">): Promise<number> {
  const [c] = await tx.select({ consent: schema.contacts.consent }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!c) return 0;
  const cache = c.consent as Record<string, string>;
  let n = 0;
  for (const purpose of MARKETING_PURPOSES) {
    const key = cacheKey(purpose)!;
    const prev = await latest(tx, contactId, purpose);
    if (prev?.status === "withdrawn" && !cache[key]) continue;
    if (!prev && !cache[key]) continue;
    // A legacy cache value without a journal row first becomes a journal row, so the history shows what was withdrawn.
    if (!prev) await tx.insert(schema.consentRecords).values({ contactId, purpose, status: "granted", channel: key, source: "import", evidence: { legacyCache: true }, actorId: "system", createdAt: new Date(Date.now() - 1) });
    if ((await write(tx, contactId, "withdrawn", { ...i, purpose, channel: i.channel ?? key })).changed) n++;
  }
  return n;
}

/** Latest row per purpose. */
export async function consentState(contactId: string, q: Q = db()): Promise<Map<ConsentPurpose, ConsentRecord>> {
  const rows = await q.select().from(schema.consentRecords).where(eq(schema.consentRecords.contactId, contactId)).orderBy(desc(schema.consentRecords.createdAt));
  const out = new Map<ConsentPurpose, ConsentRecord>();
  for (const r of rows) if (!out.has(r.purpose)) out.set(r.purpose, r);
  return out;
}

/**
 * Is there a consent for the purpose? The journal decides; a marketing channel with no journal row falls back to the legacy
 * cache (contacts created or imported before wave 4). A cache that lost the key (edited in the old form) means «no».
 */
export async function hasConsent(contactId: string, purpose: ConsentPurpose, q: Q = db()): Promise<boolean> {
  const [c] = await q.select({ consent: schema.contacts.consent }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!c) return false;
  const rec = await latest(q, contactId, purpose);
  const key = cacheKey(purpose);
  if (key) {
    const cached = Boolean((c.consent as Record<string, string>)[key]);
    return cached && rec?.status !== "withdrawn";
  }
  return rec?.status === "granted";
}

export type ConsentRow = { purpose: ConsentPurpose; status: "granted" | "withdrawn" | "none"; at: Date | null; source: string | null; channel: string | null; textVersion: string | null; legacy: boolean };

/** What the card shows: one row per purpose that has a journal row or a legacy cache entry, plus the history. */
export async function consentOverview(contactId: string): Promise<{ rows: ConsentRow[]; history: ConsentRecord[] }> {
  const [c] = await db().select({ consent: schema.contacts.consent }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
  const cache = (c?.consent ?? {}) as Record<string, string>;
  const state = await consentState(contactId);
  const rows: ConsentRow[] = [];
  for (const p of CONSENT_PURPOSES) {
    const rec = state.get(p);
    const key = cacheKey(p);
    if (rec) rows.push({ purpose: p, status: key && rec.status === "granted" && !cache[key] ? "none" : rec.status, at: rec.createdAt, source: rec.source, channel: rec.channel, textVersion: rec.textVersion, legacy: false });
    else if (key && cache[key]) rows.push({ purpose: p, status: "granted", at: new Date(cache[key]), source: null, channel: key, textVersion: null, legacy: true });
  }
  const history = await db().select().from(schema.consentRecords).where(eq(schema.consentRecords.contactId, contactId)).orderBy(desc(schema.consentRecords.createdAt)).limit(30);
  return { rows, history };
}

export { isMarketingPurpose };
