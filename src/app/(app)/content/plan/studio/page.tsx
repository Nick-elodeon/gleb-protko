import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { aiReady } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getScope } from "@/lib/scope";
import { PlanStudio } from "./plan-studio";
import { parseHandoff } from "./studio-state";

export const dynamic = "force-dynamic";

/** The plan studio: its own screen for «Собрать план» (was a dialog on the plan page). */
export default async function PlanStudioPage({ searchParams }: { searchParams: Promise<{ build?: string; goal?: string; biz?: string; lang?: string }> }) {
  const sp = await searchParams;
  const s = await requireSession("viewer");
  const only = s.businesses.length === 1 ? await getBrand(s.businesses[0]!).catch(() => null) : null;
  const first = only?.defaultLanguages?.[0];
  const defaultLanguage = first === "ru" || first === "en" ? first : "lv";
  const scope = await getScope();
  return (
    <PlanStudio
      businesses={s.businesses} scope={scope} aiReady={await aiReady()} defaultLanguage={defaultLanguage}
      handoff={parseHandoff(sp, s.businesses)} canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} userId={s.userId}
    />
  );
}
