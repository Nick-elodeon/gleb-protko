/** Guard of the «SEO → по запросам и топам» pages: the SEO right + both flags; one business at a time (`?biz=`), never «both». */
import { notFound } from "next/navigation";
import { getSession, type Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";

export async function searchPage(biz: string | undefined): Promise<{ s: Session; business: Business; owner: boolean; money: boolean }> {
  const s = await getSession();
  const f = await loadFeatureFlags();
  if (!s || !can(s, "seo.run") || f["content.seo"] !== true || f["content.seo_search"] !== true) notFound();
  const business = (s.businesses as string[]).includes(biz ?? "") ? (biz as Business) : s.businesses.includes("homestory") ? "homestory" : s.businesses[0];
  if (!business) notFound();
  return { s, business, owner: can(s, "integration.manage", {}), money: can(s, "ads.read", { business }) };
}

export const BIZ_LABEL: Record<Business, string> = { homestory: "HomeStory", polar: "Polar Recovery Club" };
export const pct = (v: number | null | undefined, digits = 0) => (v == null ? "—" : `${(v * 100).toFixed(digits)} %`);
export const pos = (v: number | null | undefined) => (v == null || v <= 0 ? "—" : v.toFixed(1));
export const int = (v: number | null | undefined) => (v == null ? "—" : new Intl.NumberFormat("ru-RU").format(Math.round(v)));
export const eur = (micros: number | null | undefined) => (micros == null ? "—" : `${(micros / 1_000_000).toFixed(2)} €`);
