/** Ссылки «куда нажать» в кабинетах рекламы. Только адреса страниц: ничего не отправляется. */
export type AdLevel = "campaign" | "adset" | "ad";

/** Ads Manager (Meta). `act` — номер кабинета с `act_` или без; без него Ads Manager откроет последний кабинет человека. */
export function metaAdsManagerUrl(level: AdLevel, id: string | null | undefined, act?: string | null): string {
  const base = "https://adsmanager.facebook.com/adsmanager/manage";
  const page = level === "campaign" ? "campaigns" : level === "adset" ? "adsets" : "ads";
  const q = new URLSearchParams();
  if (act) q.set("act", act.replace(/^act_/, ""));
  if (id) q.set(level === "campaign" ? "selected_campaign_ids" : level === "adset" ? "selected_adset_ids" : "selected_ad_ids", id);
  const s = q.toString();
  return `${base}/${page}${s ? `?${s}` : ""}`;
}

/** Google Ads: страница кампаний (с выбранной кампанией, если известен номер). */
export function googleAdsUrl(campaignId?: string | null): string {
  return `https://ads.google.com/aw/campaigns${campaignId && /^\d+$/.test(campaignId) ? `?campaignId=${campaignId}` : ""}`;
}

export const adsManagerLabel = (platform: string) => (platform === "google" ? "Открыть Google Ads" : "Открыть Ads Manager");
