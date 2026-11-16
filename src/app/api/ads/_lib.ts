import { requireSession, type Session } from "@/lib/auth";
import { assertCan, type Action } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { HttpError } from "@/lib/auth";

/** Сессия для рекламы: `ads.read` / `ads.analyze` и, где нужно, включённый флаг `ads.analysis` (иначе 404, как у отсутствующей страницы). */
export async function adsSession(action: Extract<Action, "ads.read" | "ads.analyze">, needFlag = false): Promise<Session> {
  const s = await requireSession(action === "ads.read" ? "viewer" : "staff");
  assertCan(s, action, {}, "Реклама вам недоступна.");
  if (needFlag && (await loadFeatureFlags())["ads.analysis"] !== true) throw new HttpError(404, "Раздел пока выключен.");
  return s;
}
