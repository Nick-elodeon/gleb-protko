import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { getScope } from "@/lib/scope";
import { TrendsView } from "./trends-view";

export const dynamic = "force-dynamic";

export default async function TrendsPage() {
  const s = await requireSession("viewer");
  if (!(await loadFeatureFlags())["content.trends"]) notFound();
  return <TrendsView scope={await getScope()} businesses={s.businesses} canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} canLab={s.businesses.some((b) => can(s, "entity.write", { business: b }))} />;
}
