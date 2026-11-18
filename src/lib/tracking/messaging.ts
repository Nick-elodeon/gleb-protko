/**
 * Attribution from the messengers and Lead Ads (G.2 / G.3; `08` §1, §2.5). The platform puts its own ids into the message / lead
 * (`ctwa_clid` and `referral.source_id` of Click-to-WhatsApp, `referral.ad_id` of Click-to-Instagram-Direct, `leadgen_id` + ad / adset /
 * campaign ids of Lead Ads): they are kept as a touch (deterministic attribution) without the banner, because nothing is read from a device.
 * The referral texts (headline, body, ad title) are untrusted and are NOT stored. Our own neutral codes (`[ref:ABCD23]`, `/start ABCD23`)
 * link a site click to the person who wrote.
 */
import { and, count, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { LeadKind } from "../db/schema/tracking";
import { numericId, clickId, type CapturedSource } from "./capture";
import { recordTouch } from "./touch";
import { resolveLead, DEDUPE_DAYS } from "./resolve";
import { refFromStart, refFromText } from "./refcode";

const blank = (o: Partial<CapturedSource>): CapturedSource => ({
  platform: "meta", campaignId: null, adsetId: null, adId: null, clickIds: {}, landingPath: null, referrerHost: null, namingOk: null,
  utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null, utmTerm: null, utmId: null, ...o,
});

export type WaReferral = { source_url?: string; source_id?: string; source_type?: string; ctwa_clid?: string; headline?: string; body?: string; media_type?: string };
export type IgReferral = { ref?: string; ad_id?: string; source?: string; type?: string; ads_context_data?: { ad_title?: string } };

/** Is this the first message of the conversation (a new dialog)? */
async function firstOfConversation(conversationId: string): Promise<boolean> {
  const [r] = await db().select({ n: count() }).from(schema.messages).where(and(eq(schema.messages.conversationId, conversationId), eq(schema.messages.direction, "in")));
  return (r?.n ?? 0) <= 1;
}

async function leadFor(business: Business, contactId: string, kind: LeadKind, sourceRef: string, at: Date) {
  return resolveLead(db(), { business, contactId, leadKind: kind, sourceRef, leadAt: at });
}

/** Link the touch of a site button (`[ref:…]` / `/start …`) to the contact who wrote. */
export async function linkRefCode(code: string | null, contactId: string, via: "wa_ref" | "tg_start"): Promise<boolean> {
  if (!code) return false;
  const T = schema.touchpoints;
  const [t] = await db().select().from(T).where(eq(T.refCode, code));
  if (!t) return false;
  if (!t.contactId) await db().update(T).set({ contactId }).where(and(eq(T.id, t.id), isNull(T.contactId)));
  if (t.visitorId) await db().insert(schema.visitorLinks).values({ visitorId: t.visitorId, contactId, via }).onConflictDoNothing();
  return true;
}

export async function onWhatsApp(p: { business: Business; contactId: string; conversationId: string; messageId: string; text: string; at: Date; referral?: WaReferral | null }): Promise<void> {
  const r = p.referral;
  const ctwa = clickId(r?.ctwa_clid);
  const adId = r?.source_type === "ad" || ctwa ? numericId(r?.source_id) : null;
  if (ctwa || adId) {
    await recordTouch(db(), {
      business: p.business, kind: "ctwa", contactId: p.contactId, occurredAt: p.at, consent: {}, platformIds: true, dedupeKey: `wa:${p.messageId}`,
      source: blank({ adId, clickIds: ctwa ? { ctwa_clid: ctwa } : {} }),
    });
  }
  const code = refFromText(p.text);
  const linked = await linkRefCode(code, p.contactId, "wa_ref");
  if (ctwa || adId || linked || (await firstOfConversation(p.conversationId))) {
    await leadFor(p.business, p.contactId, "wa", ctwa || adId ? `msg:wa:${p.messageId}` : `conv:${p.conversationId}`, p.at);
  }
}

export async function onInstagram(p: { business: Business; contactId: string; conversationId: string; messageId: string; senderId: string; at: Date; referral?: IgReferral | null }): Promise<void> {
  const r = p.referral;
  const adId = (r?.source ?? "").toUpperCase() === "ADS" || r?.ad_id ? numericId(r?.ad_id) : null;
  if (adId) {
    await recordTouch(db(), {
      business: p.business, kind: "ig_dm", contactId: p.contactId, occurredAt: p.at, consent: {}, platformIds: true, dedupeKey: `ig:${p.messageId}`,
      source: blank({ adId, clickIds: { ig_sid: p.senderId.slice(0, 64) } }),
    });
  }
  if (adId || (await firstOfConversation(p.conversationId))) {
    await leadFor(p.business, p.contactId, "ig_dm", adId ? `msg:ig:${p.messageId}` : `conv:${p.conversationId}`, p.at);
  }
}

export async function onTelegramStart(p: { business: Business; contactId: string; conversationId: string; text: string; at: Date }): Promise<void> {
  const code = refFromStart(p.text);
  const linked = await linkRefCode(code, p.contactId, "tg_start");
  if (linked || (await firstOfConversation(p.conversationId))) await leadFor(p.business, p.contactId, "tg", `conv:${p.conversationId}`, p.at);
}

/** Lead Ads: ids of the lead (from the webhook and the Graph API). Field NAMES only: values live in the contact. */
export type LeadAdsIds = { leadgenId: string; pageId?: string | null; formId?: string | null; adId?: string | null; adsetId?: string | null; campaignId?: string | null; adName?: string | null; adsetName?: string | null; campaignName?: string | null; createdTime?: string | null; fieldNames?: string[] };

export async function saveMetaLead(business: Business | null, ids: LeadAdsIds, enriched: boolean): Promise<void> {
  const created = ids.createdTime ? new Date(ids.createdTime) : null;
  const v = {
    business, pageId: ids.pageId ?? null, formId: numericId(ids.formId), adId: numericId(ids.adId), adsetId: numericId(ids.adsetId), campaignId: numericId(ids.campaignId),
    adName: ids.adName?.slice(0, 200) ?? null, adsetName: ids.adsetName?.slice(0, 200) ?? null, campaignName: ids.campaignName?.slice(0, 200) ?? null,
    createdTime: created && !Number.isNaN(created.getTime()) ? created : null, fieldNames: (ids.fieldNames ?? []).map((f) => f.slice(0, 60)).slice(0, 40),
    status: (business ? (enriched ? "enriched" : "received") : "unrouted") as "enriched" | "received" | "unrouted", ...(enriched ? { enrichedAt: new Date() } : {}),
  };
  await db().insert(schema.metaLeads).values({ leadgenId: ids.leadgenId, ...v }).onConflictDoUpdate({ target: schema.metaLeads.leadgenId, set: v });
}

export async function onMetaLead(p: { business: Business; contactId: string; dealId: string; ids: LeadAdsIds; at: Date }): Promise<void> {
  await db().update(schema.metaLeads).set({ contactId: p.contactId, dealId: p.dealId }).where(eq(schema.metaLeads.leadgenId, p.ids.leadgenId));
  await recordTouch(db(), {
    business: p.business, kind: "meta_lead", contactId: p.contactId, occurredAt: p.at, consent: {}, platformIds: true, dedupeKey: `leadgen:${p.ids.leadgenId}`,
    source: blank({ campaignId: numericId(p.ids.campaignId), adsetId: numericId(p.ids.adsetId), adId: numericId(p.ids.adId), clickIds: { leadgen_id: p.ids.leadgenId }, utmCampaign: p.ids.campaignName?.slice(0, 120) ?? null }),
  });
  await resolveLead(db(), { business: p.business, contactId: p.contactId, leadKind: "meta_lead", sourceRef: `deal:${p.dealId}`, leadAt: p.at, dealId: p.dealId });
}

export const MESSAGE_LEAD_DEDUPE_DAYS = DEDUPE_DAYS;

/** `meta.lead.enrich`: leads that came without a token (or before the Graph call worked) get their ids later; the touch and the lead follow. */
export async function enrichMetaLeads(limit = 50): Promise<{ enriched: number }> {
  const { env } = await import("../env");
  const token = env().META_ADS_ACCESS_TOKEN ?? env().IG_ACCESS_TOKEN;
  if (!token) return { enriched: 0 };
  const { graphBase, metaCall } = await import("../integrations/http");
  const rows = await db().select().from(schema.metaLeads).where(and(eq(schema.metaLeads.status, "received"), isNull(schema.metaLeads.enrichedAt))).limit(limit);
  let enriched = 0;
  for (const m of rows) {
    try {
      const j = await metaCall<{ ad_id?: string; adset_id?: string; campaign_id?: string; form_id?: string; ad_name?: string; adset_name?: string; campaign_name?: string; created_time?: string }>(graphBase("facebook"), "GET", encodeURIComponent(m.leadgenId), { fields: "ad_id,adset_id,adset_name,campaign_id,campaign_name,ad_name,form_id,created_time" }, token);
      const ids: LeadAdsIds = { leadgenId: m.leadgenId, pageId: m.pageId, formId: j.form_id ?? m.formId, adId: j.ad_id ?? m.adId, adsetId: j.adset_id ?? null, campaignId: j.campaign_id ?? null, adName: j.ad_name ?? null, adsetName: j.adset_name ?? null, campaignName: j.campaign_name ?? null, createdTime: j.created_time ?? null, fieldNames: m.fieldNames };
      await saveMetaLead(m.business, ids, true);
      if (m.business && m.contactId && m.dealId) {
        await db().update(schema.touchpoints).set({ campaignId: numericId(ids.campaignId), adsetId: numericId(ids.adsetId), adId: numericId(ids.adId) }).where(eq(schema.touchpoints.dedupeKey, `leadgen:${m.leadgenId}`));
        const [la] = await db().select().from(schema.leadAttribution).where(eq(schema.leadAttribution.sourceRef, `deal:${m.dealId}`));
        if (la) await resolveLead(db(), { business: m.business, contactId: m.contactId, leadKind: "meta_lead", sourceRef: la.sourceRef, leadAt: la.leadAt, dealId: m.dealId });
      }
      enriched++;
    } catch (e) { console.error("[meta.lead.enrich]", (e as Error).name); }
  }
  return { enriched };
}
