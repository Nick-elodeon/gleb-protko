/**
 * Serializers of outgoing conversions (M6-4 / M6-5; `08` §5.1–5.2, `11` §4.3 п.5, MARKETING-PLAN G.7, 6.3). Pure.
 *
 *  - WHITE LIST: the payload is built field by field from a typed input; nothing from the input is spread. `assertWhitelisted` checks
 *    the result recursively, so a future edit cannot leak a field silently.
 *  - Hashing: SHA-256 (hex) of the normalized e-mail / phone. Meta: e-mail trim + lower case, phone digits with country code, no
 *    leading zeros. Google: e-mail trim + lower case (dots before @gmail.com / @googlemail.com removed), phone E.164.
 *    NOT hashed: ip, user agent, fbc, fbp, lead_id, ctwa_clid, ig_sid, account ids, click ids.
 *  - Never: health questionnaire, contraindications, clearance, a service name or a condition (`custom_data` = value + currency only),
 *    the query of a URL. A state / health word in the campaign name, UTM or landing path blocks the event (`blocked_sensitive`).
 *  - Only e-mail and phone are hashed and sent (the stricter `11` §4.3 п.5; names / city are not sent).
 */
import { createHash } from "node:crypto";
import { lintName, STATE_WORDS } from "../marketing/creative/lint";

export const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

export function normEmail(v: string | null | undefined, platform: "meta" | "google" = "meta"): string | null {
  if (!v) return null;
  let e = v.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return null;
  if (platform === "google") {
    const [local, domain] = e.split("@");
    if (domain === "gmail.com" || domain === "googlemail.com") e = `${local.replace(/\./g, "")}@${domain}`;
  }
  return e;
}
/** Digits with the country code (Latvian 8-digit numbers get 371). Meta: no «+»; Google: E.164 with «+». */
export function normPhone(v: string | null | undefined, platform: "meta" | "google" = "meta"): string | null {
  if (!v) return null;
  let d = v.replace(/[^\d+]/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  d = d.replace(/\+/g, "").replace(/^0+/, "");
  if (d.length === 8) d = `371${d}`;
  if (d.length < 8 || d.length > 15) return null;
  return platform === "google" ? `+${d}` : d;
}

// ------------------------------------------------------------------ sensitivity

/** Keys that can never be part of an outgoing event, wherever they come from. */
const HEALTH_KEY = /(health|waiver|anket|анкет|questionnaire|contraind|противопок|clearance|diagnos|диагноз|condition|состояни|symptom|medical|medic|pregnan|беремен|blood|давлени|allerg|аллерг)/i;

export type SensitiveInput = { campaignName?: string | null; utmCampaign?: string | null; landingPath?: string | null; extra?: Record<string, unknown> | null };

/** A reason to block the event, or null. */
export function sensitiveReason(i: SensitiveInput): string | null {
  for (const k of Object.keys(i.extra ?? {})) if (HEALTH_KEY.test(k)) return `поле «${k}» относится к здоровью`;
  for (const [label, v] of [["кампания", i.campaignName], ["utm_campaign", i.utmCampaign]] as const) {
    if (v && lintName("utm", v.replace(/[_\-.]/g, " ")).some((f) => f.level === "block")) return `${label} содержит слово о состоянии или здоровье`;
  }
  if (i.landingPath) {
    const words = decodeURIComponent(i.landingPath).replace(/[\/_\-.]/g, " ");
    STATE_WORDS.lastIndex = 0;
    if (STATE_WORDS.test(words) || lintName("utm", words).some((f) => f.level === "block")) return "адрес страницы содержит слово о состоянии или здоровье";
  }
  return null;
}

/** `https://host/path` without query and fragment; null when not https / unparseable. */
export function cleanSourceUrl(v: string | null | undefined): string | null {
  if (!v) return null;
  try { const u = new URL(v); if (u.protocol !== "https:") return null; return `${u.origin}${u.pathname}`.slice(0, 300); } catch { return null; }
}

// ------------------------------------------------------------------ Meta CAPI

export const META_EVENT_NAMES = ["Lead", "LeadSubmitted", "QualifiedLead", "Schedule", "Purchase", "Contact"] as const;
export type MetaEventName = (typeof META_EVENT_NAMES)[number];
export type MetaActionSource = "website" | "business_messaging" | "physical_store" | "system_generated" | "phone_call" | "chat" | "other";

export type MetaEventInput = {
  eventName: MetaEventName; actionSource: MetaActionSource; eventTime: Date; eventId: string;
  eventSourceUrl?: string | null; messagingChannel?: "whatsapp" | "instagram" | null;
  email?: string | null; phone?: string | null; ip?: string | null; userAgent?: string | null;
  fbc?: string | null; fbp?: string | null; leadId?: string | null; ctwaClid?: string | null; wabaId?: string | null; igSid?: string | null; igAccountId?: string | null;
  valueCents?: number | null; currency?: string | null;
  /** May hashed contact data be included (consent)? Without it only platform ids go. */
  withUserData: boolean;
};

export const META_TOP_KEYS = ["event_name", "event_time", "event_id", "action_source", "event_source_url", "messaging_channel", "user_data", "custom_data"] as const;
export const META_USER_KEYS = ["em", "ph", "client_ip_address", "client_user_agent", "fbc", "fbp", "lead_id", "ctwa_clid", "whatsapp_business_account_id", "ig_sid", "instagram_business_account_id"] as const;
export const META_CUSTOM_KEYS = ["value", "currency"] as const;

export function buildMetaEvent(i: MetaEventInput): Record<string, unknown> {
  if (!(META_EVENT_NAMES as readonly string[]).includes(i.eventName)) throw new Error(`event_name не из белого списка: ${i.eventName}`);
  const ud: Record<string, unknown> = {};
  if (i.withUserData) {
    const em = normEmail(i.email, "meta"), ph = normPhone(i.phone, "meta");
    if (em) ud.em = [sha256(em)];
    if (ph) ud.ph = [sha256(ph)];
    if (i.ip) ud.client_ip_address = i.ip;
    if (i.userAgent) ud.client_user_agent = i.userAgent;
    if (i.fbc) ud.fbc = i.fbc;
    if (i.fbp) ud.fbp = i.fbp;
  }
  if (i.leadId && /^\d{8,20}$/.test(i.leadId)) ud.lead_id = i.leadId;
  if (i.ctwaClid) ud.ctwa_clid = i.ctwaClid;
  if (i.wabaId) ud.whatsapp_business_account_id = i.wabaId;
  if (i.igSid) ud.ig_sid = i.igSid;
  if (i.igAccountId) ud.instagram_business_account_id = i.igAccountId;
  const out: Record<string, unknown> = {
    event_name: i.eventName, event_time: Math.floor(i.eventTime.getTime() / 1000), event_id: i.eventId, action_source: i.actionSource, user_data: ud,
  };
  const url = cleanSourceUrl(i.eventSourceUrl);
  if (url) out.event_source_url = url;
  if (i.actionSource === "business_messaging" && i.messagingChannel) out.messaging_channel = i.messagingChannel;
  if (i.valueCents != null && i.valueCents > 0) out.custom_data = { value: Math.round(i.valueCents) / 100, currency: (i.currency ?? "EUR").toUpperCase() };
  assertWhitelisted(out, "meta");
  return out;
}

/** Meta refuses a website event without a source URL; a messaging event without its click / sender id is useless. */
export function metaEventProblem(e: Record<string, unknown>): string | null {
  const ud = (e.user_data ?? {}) as Record<string, unknown>;
  if (e.action_source === "website" && !e.event_source_url) return "нет адреса страницы (event_source_url)";
  if (e.action_source === "business_messaging" && !ud.ctwa_clid && !ud.ig_sid) return "нет ctwa_clid / ig_sid";
  if (!Object.keys(ud).length) return "нет данных для сопоставления (согласия на передачу контактов нет, платформенных id нет)";
  return null;
}

// ------------------------------------------------------------------ Google Data Manager

export type GoogleEventInput = {
  transactionId: string; eventTime: Date; tzOffset?: string;
  gclid?: string | null; wbraid?: string | null; gbraid?: string | null;
  email?: string | null; phone?: string | null; withUserData: boolean;
  valueCents?: number | null; currency?: string | null; destinationRef: string;
  adUserData: boolean; adPersonalization: boolean;
};
export const GOOGLE_EVENT_KEYS = ["transactionId", "eventTimestamp", "eventSource", "adIdentifiers", "userData", "conversionValue", "currency", "destinationReferences", "consent"] as const;

/** ISO 8601 with the offset of Riga at that moment (`2026-11-18T15:07:01+02:00`). */
export function rigaTimestamp(d: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "longOffset" }).formatToParts(d);
  const p = (t: string) => parts.find((x) => x.type === t)?.value ?? "";
  const off = p("timeZoneName").replace("GMT", "") || "+00:00";
  return `${p("year")}-${p("month")}-${p("day")}T${p("hour")}:${p("minute")}:${p("second")}${off.length === 3 ? `${off}:00` : off}`;
}

export function buildGoogleEvent(i: GoogleEventInput): Record<string, unknown> {
  const ids: Record<string, string> = {};
  // priority gclid → wbraid → gbraid: exactly one goes
  if (i.gclid) ids.gclid = i.gclid; else if (i.wbraid) ids.wbraid = i.wbraid; else if (i.gbraid) ids.gbraid = i.gbraid;
  const out: Record<string, unknown> = {
    transactionId: i.transactionId, eventTimestamp: rigaTimestamp(i.eventTime), eventSource: "WEB", destinationReferences: [i.destinationRef],
    consent: { adUserData: i.adUserData ? "CONSENT_GRANTED" : "CONSENT_DENIED", adPersonalization: i.adPersonalization ? "CONSENT_GRANTED" : "CONSENT_DENIED" },
  };
  if (Object.keys(ids).length) out.adIdentifiers = ids;
  // user identifiers only with consent, and Google ignores them for gbraid / wbraid without gclid
  if (i.withUserData && i.adUserData) {
    const list: Record<string, string>[] = [];
    const em = normEmail(i.email, "google"), ph = normPhone(i.phone, "google");
    if (em) list.push({ emailAddress: sha256(em) });
    if (ph) list.push({ phoneNumber: sha256(ph) });
    if (list.length) out.userData = { userIdentifiers: list };
  }
  if (i.valueCents != null && i.valueCents > 0) { out.conversionValue = Math.round(i.valueCents) / 100; out.currency = (i.currency ?? "EUR").toUpperCase(); }
  assertWhitelisted(out, "google");
  return out;
}

const ALLOWED: Record<"meta" | "google", Record<string, readonly string[] | "leaf" | "any-leaf">> = {
  meta: { "": META_TOP_KEYS, user_data: META_USER_KEYS, custom_data: META_CUSTOM_KEYS },
  google: { "": GOOGLE_EVENT_KEYS, adIdentifiers: ["gclid", "wbraid", "gbraid"], userData: ["userIdentifiers"], "userData.userIdentifiers[]": ["emailAddress", "phoneNumber"], consent: ["adUserData", "adPersonalization"] },
};

/** Throws when the payload has a key that is not on the white list (recursive). */
export function assertWhitelisted(payload: Record<string, unknown>, platform: "meta" | "google"): void {
  const rules = ALLOWED[platform];
  const walk = (obj: Record<string, unknown>, path: string) => {
    const allowed = rules[path];
    if (!Array.isArray(allowed)) throw new Error(`Поле «${path}» не из белого списка`);
    for (const [k, v] of Object.entries(obj)) {
      if (!allowed.includes(k)) throw new Error(`Поле «${path ? `${path}.` : ""}${k}» не из белого списка`);
      const child = path ? `${path}.${k}` : k;
      if (Array.isArray(v)) {
        for (const x of v) if (x && typeof x === "object") walk(x as Record<string, unknown>, `${child}[]`);
      } else if (v && typeof v === "object") walk(v as Record<string, unknown>, child);
    }
  };
  walk(payload, "");
}
