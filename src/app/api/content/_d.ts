import { requireSession, type Session } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { NotFound } from "@/lib/crm/errors";
import type { Business } from "@/lib/db/schema";

/** Session for a package D screen: the feature flag must be on (else 404, as if the screen did not exist). Writes need staff or above. */
export async function dSession(flag: "content.plan" | "content.library" | "content.trends" | "content.knowledge", write = false): Promise<Session> {
  const s = await requireSession(write ? "staff" : "viewer");
  if (!(await loadFeatureFlags())[flag]) throw new NotFound("Раздел пока выключен.");
  return s;
}

/** `?business=` of a request, limited to the person's businesses. */
export function bizParam(s: Session, raw: string | null): Business {
  const b = raw === "homestory" || raw === "polar" ? raw : s.businesses[0] ?? "polar";
  return s.businesses.includes(b) ? b : s.businesses[0] ?? "polar";
}
