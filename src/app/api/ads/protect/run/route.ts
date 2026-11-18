import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { enforceRate } from "@/lib/links/rate-limit";
import { runProtectSweep } from "@/lib/ads/protect/sweep";
import type { Business } from "@/lib/db/schema";

/**
 * «Запустить сейчас» (`12` §2.6 «сбой самой защиты»): one round of the protection from the WEB process — it works while the worker is
 * dead. Only the businesses of the person; once a minute.
 */
export const POST = route(async () => {
  const s = await requireSession("viewer");
  if ((await loadFeatureFlags())["ads.protection"] !== true) throw new HttpError(404, "Защита бюджета выключена.");
  const mine = (s.businesses as Business[]).filter((b) => can(s, "ads.propose", { business: b }));
  if (!mine.length) throw new HttpError(403, "Запускать проверку могут владелец и менеджер бизнеса.");
  await enforceRate(`protect:run:${s.userId}`, { max: 1, windowMs: 60_000 });
  const r = await runProtectSweep(new Date(), mine);
  return json({ ok: r.ok, result: r });
});
