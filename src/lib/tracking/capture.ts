/**
 * Source capture (MARKETING-PLAN G.3, `08` §2.1–2.3). Pure: what a touch may carry. No personal data ever: the landing path loses its
 * query, the referrer keeps only the host, free texts are cut. The platform comes from the click id first (a click id is proof), then from
 * the UTM vocabulary (`utm_source=meta|google`, `utm_medium=paid_social|cpc|…`), then from the referrer.
 */
import type { ClickIds, TouchPlatform } from "../db/schema/tracking";

export type UtmFields = { utmSource?: string | null; utmMedium?: string | null; utmCampaign?: string | null; utmContent?: string | null; utmTerm?: string | null; utmId?: string | null };
export type CapturedSource = UtmFields & {
  platform: TouchPlatform;
  campaignId: string | null; adsetId: string | null; adId: string | null;
  clickIds: ClickIds;
  landingPath: string | null; referrerHost: string | null;
  namingOk: boolean | null;
};

const CLICK_KEYS = ["gclid", "gbraid", "wbraid", "fbclid"] as const;
const PAID_MEDIUMS = new Set(["cpc", "paid_social", "paid_video", "display", "ppc", "paid"]);
const META_SOURCES = new Set(["meta", "facebook", "fb", "instagram", "ig"]);
const GOOGLE_SOURCES = new Set(["google", "adwords", "youtube"]);
const SEARCH_HOSTS = /(^|\.)(google|bing|yandex|duckduckgo)\./i;
const SOCIAL_HOSTS = /(^|\.)(facebook|instagram|fb|l\.instagram|lm\.facebook|t\.co|tiktok)\./i;

/** Short, printable, without control characters; null when empty. */
export function clean(v: unknown, max = 120): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return t ? t.slice(0, max) : null;
}
/** Ids of the platforms are digits (Meta / Google); anything else is dropped. */
export const numericId = (v: unknown): string | null => { const t = clean(v, 32); return t && /^\d{3,30}$/.test(t) ? t : null; };
/** Click ids: URL-safe characters only, case kept (fbclid is case-sensitive). */
export const clickId = (v: unknown): string | null => { const t = clean(v, 512); return t && /^[A-Za-z0-9_\-.~]+$/.test(t) ? t : null; };

/** Campaign naming convention `{biz}_{plat}_{goal}_{geo}_{lang}_{offer}_{yymm}` (`08` §2.1). */
export const NAMING_RE = /^(prc|hs)_(meta|goog)_(book|lead|msg|brand|rmk|aware)_(riga|pinki|lv)_(lv|ru|en)_[a-z0-9]{2,20}_\d{4}$/;
export const namingOk = (campaign: string | null | undefined): boolean | null => (campaign ? NAMING_RE.test(campaign.trim().toLowerCase()) : null);

/** Path only: no query, no fragment, no e-mail-like or long digit segments (personal data in URLs). */
export function safePath(v: unknown): string | null {
  const t = clean(v, 300);
  if (!t) return null;
  let path = t;
  try { path = new URL(t, "https://x.invalid").pathname; } catch { path = t.split(/[?#]/)[0]; }
  path = path.split("/").map((seg) => (/@|%40/.test(seg) || /\d{6,}/.test(seg) ? ":redacted" : seg)).join("/");
  return path.slice(0, 200) || "/";
}
export function hostOf(v: unknown): string | null {
  const t = clean(v, 300);
  if (!t) return null;
  try { return new URL(t.includes("://") ? t : `https://${t}`).hostname.toLowerCase().slice(0, 120) || null; } catch { return null; }
}

export function platformOf(s: { clickIds: ClickIds; utmSource?: string | null; utmMedium?: string | null; referrerHost?: string | null }): TouchPlatform {
  if (s.clickIds.gclid || s.clickIds.gbraid || s.clickIds.wbraid) return "google";
  if (s.clickIds.fbclid || s.clickIds.ctwa_clid || s.clickIds.leadgen_id) return "meta";
  const src = (s.utmSource ?? "").toLowerCase(), med = (s.utmMedium ?? "").toLowerCase();
  if (src) {
    if (META_SOURCES.has(src)) return PAID_MEDIUMS.has(med) ? "meta" : "organic";
    if (GOOGLE_SOURCES.has(src)) return PAID_MEDIUMS.has(med) ? "google" : "organic";
    return PAID_MEDIUMS.has(med) ? "other" : "organic";
  }
  if (s.referrerHost && (SEARCH_HOSTS.test(s.referrerHost) || SOCIAL_HOSTS.test(s.referrerHost))) return "organic";
  return s.referrerHost ? "other" : "direct";
}
export const isPaid = (p: TouchPlatform | "unknown" | null | undefined) => p === "meta" || p === "google";

/** From the query of a landing URL (or an object with the same keys: the tag sends what it read). */
export function captureFrom(params: URLSearchParams | Record<string, unknown>, extra: { landing?: unknown; referrer?: unknown; ownHost?: string | null } = {}): CapturedSource {
  const get = (k: string) => (params instanceof URLSearchParams ? params.get(k) : params[k]);
  const clickIds: ClickIds = {};
  for (const k of CLICK_KEYS) { const v = clickId(get(k)); if (v) clickIds[k] = v; }
  const utm: UtmFields = {
    utmSource: clean(get("utm_source"), 60)?.toLowerCase() ?? null, utmMedium: clean(get("utm_medium"), 60)?.toLowerCase() ?? null,
    utmCampaign: clean(get("utm_campaign"), 120), utmContent: clean(get("utm_content"), 120), utmTerm: clean(get("utm_term"), 120), utmId: numericId(get("utm_id")),
  };
  let referrerHost = hostOf(extra.referrer);
  if (referrerHost && extra.ownHost && referrerHost === extra.ownHost) referrerHost = null; // internal navigation is not a source
  const campaignId = numericId(get("gp_c")) ?? utm.utmId ?? null;
  return {
    ...utm, clickIds, platform: platformOf({ clickIds, utmSource: utm.utmSource, utmMedium: utm.utmMedium, referrerHost }),
    campaignId, adsetId: numericId(get("gp_as")), adId: numericId(get("gp_ad")),
    landingPath: safePath(extra.landing), referrerHost, namingOk: namingOk(utm.utmCampaign),
  };
}

/** Does the touch carry anything worth storing (a source), or is it a bare direct visit? */
export const hasSource = (c: Pick<CapturedSource, "platform" | "utmSource" | "clickIds" | "referrerHost">) =>
  c.platform !== "direct" || Boolean(c.utmSource) || Object.keys(c.clickIds).length > 0;
