import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { aiReady } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getScope } from "@/lib/scope";
import { PlanStudio } from "./plan-studio";
import { parseHandoff } from "./studio-state";
import { brandFirstLang, type PlanLang } from "@/lib/content/wp4/plan-lang";

export const dynamic = "force-dynamic";

/** The plan studio: its own screen for «Собрать план» (was a dialog on the plan page). */
export default async function PlanStudioPage({ searchParams }: { searchParams: Promise<{ build?: string; goal?: string; biz?: string; lang?: string; from?: string }> }) {
  const sp = await searchParams;
  const s = await requireSession("viewer");
  // P1-15: each business's own language; the studio picks by the businesses chosen (the header's one by default)
  const brandLang = Object.fromEntries(await Promise.all(s.businesses.map(async (b) => [b, brandFirstLang((await getBrand(b).catch(() => null))?.defaultLanguages)] as const))) as Record<string, PlanLang>;
  const scope = await getScope();
  return (
    <PlanStudio
      businesses={s.businesses} scope={scope} aiReady={await aiReady()} brandLang={brandLang}
      handoff={parseHandoff(sp, s.businesses)} from={typeof sp.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : null} canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} userId={s.userId}
    />
  );
}
