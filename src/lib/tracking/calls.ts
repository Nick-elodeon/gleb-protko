/**
 * Calls (M6-3, MARKETING-PLAN G.3, `08` §2.6). Google forwarding numbers are not available in Latvia, so: a click on `tel:` on a site is an
 * intent touch (`/api/t/intent`, kind `tel_click`); static numbers per source are the owner's decision (`settings.tracking.callNumbers`,
 * label → source); every call entered in the panel REQUIRES «Откуда узнали?» (chip key). The caller's number is kept only as
 * `hashPersonal` in `call_events` (the contact card has the phone as before); calls are never recorded.
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import { HttpError, type Session } from "../auth";
import { assertCan } from "../auth/can";
import { hashPersonal } from "../crypto";
import { normalizePhone } from "../crm/service";
import { getSetting } from "../settings";
import { mutate, userActor, withTx } from "../mutate";
import { HOW_FOUND_CHIPS } from "../marketing/attribution-normalize";
import type { TouchPlatform } from "../db/schema/tracking";
import { recordTouch } from "./touch";
import { resolveLead } from "./resolve";

export type CallInput = {
  business: Business; startedAt: Date; durationSec?: number | null; callerPhone?: string | null; contactId?: string | null;
  /** Label of the static number that was called (`site`, `google_ads`, `meta_ads`, `gbp`…), when numbers per source exist. */
  numberLabel?: string | null;
  /** «Откуда узнали?» — chip key, mandatory. */
  sourceManual: string;
  name?: string | null;
};

const LABEL_PLATFORM: Record<string, TouchPlatform> = { google_ads: "google", meta_ads: "meta", site: "organic", gbp: "organic" };

/** Platform of a static number label from the owner's table; unknown label → null (no touch). */
export async function platformOfNumber(business: Business, label: string | null | undefined): Promise<TouchPlatform | null> {
  if (!label) return null;
  const t = await getSetting("tracking");
  const row = t.callNumbers.find((n) => n.label === label && n.business === business);
  if (!row) return null;
  return LABEL_PLATFORM[row.source] ?? "other";
}

export async function recordCall(s: Session, i: CallInput): Promise<{ callId: string; leadId: string; contactId: string; duplicate: boolean }> {
  assertCan(s, "tracking.mark", { business: i.business }, "Звонки вносит владелец или менеджер своего бизнеса.");
  if (!HOW_FOUND_CHIPS[i.business].some((c) => c.key === i.sourceManual)) throw new HttpError(422, "Выберите, откуда человек узнал о вас: без ответа звонок не сохраняется.");
  if (Number.isNaN(i.startedAt.getTime()) || i.startedAt.getTime() > Date.now() + 5 * 60_000) throw new HttpError(422, "Время звонка указано неверно.");
  const phone = normalizePhone(i.callerPhone ?? null);
  if (!i.contactId && !phone) throw new HttpError(422, "Укажите номер звонившего или выберите клиента.");
  const platform = await platformOfNumber(i.business, i.numberLabel);
  return withTx(async (tx) => {
    let contactId = i.contactId ?? null;
    if (contactId) {
      const [c] = await tx.select({ id: schema.contacts.id, businesses: schema.contacts.businesses }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
      if (!c) throw new HttpError(404, "Клиент не найден.");
    } else {
      const [found] = await tx.select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.phone, phone!)).limit(1);
      contactId = found?.id ?? (await tx.insert(schema.contacts).values({ name: i.name?.trim().slice(0, 120) || `Звонок ${phone}`, phone, businesses: [i.business], source: "phone" }).returning({ id: schema.contacts.id }))[0].id;
    }
    let touchId: string | null = null;
    if (platform) {
      const t = await recordTouch(tx, {
        business: i.business, kind: "call", contactId, occurredAt: i.startedAt, consent: {},
        source: { platform, utmSource: "call_number", utmMedium: platform === "meta" || platform === "google" ? "cpc" : null, utmCampaign: i.numberLabel ?? null, utmContent: null, utmTerm: null, utmId: null, campaignId: null, adsetId: null, adId: null, clickIds: {}, landingPath: null, referrerHost: null, namingOk: null },
      });
      touchId = t.id;
    }
    const [call] = await tx.insert(schema.callEvents).values({
      business: i.business, startedAt: i.startedAt, durationSec: i.durationSec ?? null, callerHash: phone ? hashPersonal(phone) : null,
      numberLabel: i.numberLabel ?? null, touchId, contactId, sourceManual: i.sourceManual, createdBy: s.userId,
    }).returning();
    const r = await resolveLead(tx, { business: i.business, contactId, leadKind: "call", sourceRef: `call:${call.id}`, leadAt: i.startedAt, selfReported: i.sourceManual });
    await mutate(tx, { entityType: "call_event", entityId: call.id, action: "create", actor: userActor(s.userId), changes: { source_manual: [null, i.sourceManual], number_label: [null, i.numberLabel ?? null] } });
    return { callId: call.id, leadId: r.row.id, contactId, duplicate: Boolean(r.duplicateOf) };
  });
}

export async function listCalls(s: Session, business: Business, limit = 30) {
  assertCan(s, "tracking.mark", { business });
  return db().select({ id: schema.callEvents.id, startedAt: schema.callEvents.startedAt, durationSec: schema.callEvents.durationSec, numberLabel: schema.callEvents.numberLabel, sourceManual: schema.callEvents.sourceManual, contactId: schema.callEvents.contactId })
    .from(schema.callEvents).where(and(eq(schema.callEvents.business, business))).orderBy(desc(schema.callEvents.startedAt)).limit(limit);
}
