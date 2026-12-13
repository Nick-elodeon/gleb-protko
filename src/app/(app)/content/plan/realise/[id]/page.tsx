import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
type Idea = Awaited<ReturnType<typeof import("@/lib/content/d/ideas").getIdea>>;
import { getIdea } from "@/lib/content/d/ideas";
import { ideaBusinessChoices, chooseIdeaBusiness } from "@/lib/content/d/idea-business";
import { BIZ_LABEL } from "@/components/ads/google/labels";
import { ChooseBusiness } from "./choose-business";
import { realiseView } from "./view";
import { safeReturnTo } from "@/lib/ui/return-to";

export const dynamic = "force-dynamic";

/**
 * «Сделать пост» из идеи плана: ONE screen prefilled from the idea — what to make (its format), the idea's text as the request, its business
 * (fixed: never mixed), its language; only the videos / photos are left to pick, then one button. The state (in work / draft ready /
 * published) is the server's: a reload, another device or a closed tab never lose it.
 */
export default async function RealisePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ format?: string; returnTo?: string | string[]; from?: string | string[] }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const s = await requireSession("viewer");
  const flags = await loadFeatureFlags();
  if (flags["content.plan"] !== true || !/^[0-9a-f-]{36}$/iu.test(id)) notFound();
  const found = await getIdea(s, id).catch(() => null);
  if (!found || found.source === "threads") notFound();
  let idea: Idea = found;
  if (!idea.business) {
    // an idea with no business asks once (only the businesses the person may use; a single one is taken at once), saves the answer on the idea
    const choices = ideaBusinessChoices(s);
    if (choices.length === 0) notFound();
    if (choices.length === 1) idea = await chooseIdeaBusiness(s, idea.id, choices[0]!);
    else return <ChooseBusiness ideaId={idea.id} title={idea.title} choices={choices.map((b) => ({ id: b, name: BIZ_LABEL[b] }))} />;
  }
  // round 3: «←» goes back where the person came from (the calendar with its week, or the plan) — `returnTo` (alias `from`)
  return realiseView(s, idea, sp.format, flags, false, safeReturnTo(sp.returnTo ?? sp.from));
}
