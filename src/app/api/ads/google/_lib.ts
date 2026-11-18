import { requireSession, HttpError, type Session } from "@/lib/auth";
import { assertCan, type Action } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";

/** Session for the Google keyword / query actions: the flag must be on (else 404 like a missing page) and the right is checked per business. */
export async function googleSession(flag: "ads.google" | "ads.keywords"): Promise<Session> {
  const s = await requireSession("staff");
  if ((await loadFeatureFlags())[flag] !== true) throw new HttpError(404, "Раздел пока выключен.");
  return s;
}
export const need = (s: Session, action: Action, business: Business, msg: string) => assertCan(s, action, { business }, msg);
