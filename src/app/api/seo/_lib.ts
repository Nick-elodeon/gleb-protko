import { requireSession, type Session } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { HttpError } from "@/lib/auth";

export async function seoSession(): Promise<Session> {
  const s = await requireSession("staff");
  assertCan(s, "seo.run", {}, "SEO-аудит вам недоступен.");
  if ((await loadFeatureFlags())["content.seo"] !== true) throw new HttpError(404, "Раздел пока выключен.");
  return s;
}
