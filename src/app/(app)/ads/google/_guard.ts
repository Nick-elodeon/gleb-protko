import { redirect } from "next/navigation";
import { getSession, type Session } from "@/lib/auth";
import { accessOf } from "@/lib/ads/google-view";
import { showSpecialist } from "@/lib/ads/specialist";

/** Order of every Google screen: session → flag `ads.google` → right `ads.read` → (scope is read by the page). */
export async function googleGuard(): Promise<{ s: Session; access: ReturnType<typeof accessOf>; specialist: boolean }> {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.google"] !== true) redirect("/marketing");
  const access = accessOf(s);
  if (!access.full) redirect("/marketing");
  return { s, access, specialist: await showSpecialist(s) };
}
