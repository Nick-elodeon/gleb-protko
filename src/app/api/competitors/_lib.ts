import { requireSession, HttpError, type Session } from "@/lib/auth";
import { assertCan, type Action } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";

/** Session for the competitors actions: the flag `ads.competitors` must be on (else 404 like a missing page); the right is checked PER BUSINESS. */
export async function competitorsSession(): Promise<Session> {
  const s = await requireSession("staff");
  if ((await loadFeatureFlags())["ads.competitors"] !== true) throw new HttpError(404, "Раздел пока выключен.");
  return s;
}
export const needC = (s: Session, action: Action, business: Business, msg = "Недостаточно прав для этого бизнеса.") => assertCan(s, action, { business }, msg);
