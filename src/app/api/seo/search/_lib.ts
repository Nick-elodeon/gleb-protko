import { requireSession, HttpError, type Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";

/** «SEO → по запросам и топам»: the SEO right + both flags (`content.seo`, `content.seo_search`); a switched-off screen answers 404. */
export async function searchSession(): Promise<Session> {
  const s = await requireSession("staff");
  assertCan(s, "seo.run", {}, "SEO вам недоступно.");
  const f = await loadFeatureFlags();
  if (f["content.seo"] !== true || f["content.seo_search"] !== true) throw new HttpError(404, "Раздел пока выключен.");
  return s;
}
/** One business per request; a person never reads or changes another brand's search data. */
export function needBiz(s: Session, business: Business) {
  if (!s.businesses.includes(business)) throw new HttpError(403, "Нет доступа к этому бренду.");
}
/** Connecting Google (sites, the access check) is the owner's step. */
export function needOwner(s: Session) {
  assertCan(s, "integration.manage", {}, "Подключение Google делает владелец.");
}
