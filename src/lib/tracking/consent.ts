/**
 * Consent rules of tracking and conversion return (MARKETING-PLAN G.3 / G.7, 6.3; `08` §4.2, §4.4; `11` §4.3).
 *
 *  - the CMP banner snapshot (`ad_storage`, `analytics_storage`, `ad_user_data`, `ad_personalization`) rides with every touch; a missing
 *    value is «denied» (Consent Mode default for the EEA);
 *  - visitor id (cookie `gp_vid`) only with `ad_storage` or `analytics_storage` granted; click ids are kept on the touch only with
 *    `ad_storage` granted, or on the lead itself when the person ticked `ad_matching` on the form;
 *  - an event leaves for Meta / Google ONLY when the touch / lead has `ad_user_data=granted` or the contact has a live `ad_matching`
 *    consent in `consent_records` (checked again right before sending: a withdrawal in between wins → `skipped_consent`).
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { ConsentSnapshot } from "../db/schema/tracking";
import { grantConsent } from "../consent/service";
import type { Actor, Tx } from "../mutate";

type G = "granted" | "denied";
const g = (v: unknown): G => (v === "granted" || v === true || v === "true" || v === 1 ? "granted" : "denied");

/** Normalize what the tag / form sent; unknown keys are dropped. */
export function normalizeSnapshot(v: unknown, at = new Date()): ConsentSnapshot {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const cmp = typeof o.cmp_version === "string" ? o.cmp_version.slice(0, 40) : undefined;
  return {
    ad_storage: g(o.ad_storage), analytics_storage: g(o.analytics_storage), ad_user_data: g(o.ad_user_data), ad_personalization: g(o.ad_personalization),
    ...(cmp ? { cmp_version: cmp } : {}), at: at.toISOString(),
  };
}

export const mayStoreVisitor = (c: ConsentSnapshot) => c.ad_storage === "granted" || c.analytics_storage === "granted";
export const mayStoreClickIds = (c: ConsentSnapshot) => c.ad_storage === "granted";
export const adUserDataGranted = (c: ConsentSnapshot | null | undefined) => c?.ad_user_data === "granted";
export const adPersonalizationGranted = (c: ConsentSnapshot | null | undefined) => c?.ad_personalization === "granted";
/** Nothing at all was granted: the touch is counted as `consent_denied` in the health metrics. */
export const allDenied = (c: ConsentSnapshot) => !mayStoreVisitor(c) && c.ad_user_data !== "granted";

/** Latest state of `ad_matching` for a contact (append-only journal: the newest row wins). */
export async function hasAdMatching(contactId: string | null | undefined): Promise<boolean> {
  if (!contactId) return false;
  const R = schema.consentRecords;
  const [r] = await db().select({ status: R.status }).from(R).where(and(eq(R.contactId, contactId), eq(R.purpose, "ad_matching"))).orderBy(desc(R.createdAt)).limit(1);
  return r?.status === "granted";
}

export type SendConsent = { allowed: boolean; via: "ad_matching" | "ad_user_data" | null; adUserData: boolean; adPersonalization: boolean };

/**
 * May an event about this contact / touch leave the panel? `ad_matching` (contact) or `ad_user_data` (touch). A withdrawal of
 * `ad_matching` blocks even when an old touch had `ad_user_data` granted: the newest explicit choice of the person wins.
 */
export async function sendConsent(contactId: string | null | undefined, touch: ConsentSnapshot | null | undefined): Promise<SendConsent> {
  const R = schema.consentRecords;
  const [r] = contactId ? await db().select({ status: R.status }).from(R).where(and(eq(R.contactId, contactId), eq(R.purpose, "ad_matching"))).orderBy(desc(R.createdAt)).limit(1) : [];
  if (r?.status === "withdrawn") return { allowed: false, via: null, adUserData: false, adPersonalization: false };
  if (r?.status === "granted") return { allowed: true, via: "ad_matching", adUserData: true, adPersonalization: adPersonalizationGranted(touch) };
  if (adUserDataGranted(touch)) return { allowed: true, via: "ad_user_data", adUserData: true, adPersonalization: adPersonalizationGranted(touch) };
  return { allowed: false, via: null, adUserData: false, adPersonalization: false };
}

/**
 * `ad_matching` ticked on a PUBLIC form (site form, /book). Anyone can type someone else's phone into a form, so an unverified form never
 * overrides the person's explicit withdrawal: when the newest record of the contact is `withdrawn`, nothing is granted (staff can record a
 * new consent in the card). Returns whether the consent was written.
 */
export async function grantAdMatchingFromForm(tx: Tx, contactId: string, evidence: Record<string, unknown>, actor: Actor): Promise<boolean> {
  const R = schema.consentRecords;
  const [r] = await tx.select({ status: R.status }).from(R).where(and(eq(R.contactId, contactId), eq(R.purpose, "ad_matching"))).orderBy(desc(R.createdAt)).limit(1);
  if (r?.status === "withdrawn") return false;
  await grantConsent(tx, contactId, { purpose: "ad_matching", channel: "web", source: "form", textVersion: AD_MATCHING_TEXT_VERSION, evidence, actor });
  return true;
}

/** The checkbox texts (unticked by default, optional), LV / RU / EN. Version is stored with the consent. */
export const AD_MATCHING_TEXT_VERSION = "ad_matching:v1-draft";
export const AD_MATCHING_TEXT: Record<"lv" | "ru" | "en", string> = {
  lv: "Ļauju izmantot manus kontaktdatus reklāmas efektivitātes mērīšanai (nosūtīt Meta un Google šifrētā veidā). Nav obligāti, var atsaukt jebkurā laikā.",
  ru: "Разрешаю использовать мои контакты для измерения эффективности рекламы (передать Meta и Google в зашифрованном виде). Необязательно, можно отозвать в любой момент.",
  en: "I allow my contact details to be used to measure advertising (sent to Meta and Google in hashed form). Optional, can be withdrawn at any time.",
};
