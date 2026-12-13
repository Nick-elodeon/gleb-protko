import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { getIdea, ideaViewsWithPosts, listIdeas } from "@/lib/content/d/ideas";
import { aiReady } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getScope } from "@/lib/scope";
import { ymd } from "@/lib/time";
import { PLAN_VIEW_COOKIE, planViewHref, planViewOf, rememberedPlanView } from "@/lib/content/wp4/plan-view";
import { brandFirstLang, type PlanLang } from "@/lib/content/wp4/plan-lang";
import { PlanBoard } from "./plan-board";
import { PlanViewTabs } from "./view-tabs";
import { CalendarView } from "../calendar/calendar-view";

export const dynamic = "force-dynamic";

/**
 * «План»: one row of views (P1-14) — «Идеи» (the week board), «Календарь» (`?view=calendar`, its own День/Неделя/Месяц), «Список» (`?pl=list`).
 * A bare `/content/plan` opens the view the person used last (cookie). Without the plan flag only the calendar exists.
 */
export default async function PlanPage({ searchParams }: { searchParams: Promise<{ view?: string; w?: string; wk?: string; g?: string; pl?: string; idea?: string; run?: string; build?: string; goal?: string; biz?: string; lang?: string }> }) {
  const sp = await searchParams;
  const s = await requireSession("viewer");
  // the old home hand-off `/content/plan?build=1&goal&biz&lang` now lives in the studio (it validates and prefills; nothing starts by itself)
  if (sp.build === "1") {
    const q = new URLSearchParams({ build: "1" });
    for (const k of ["biz", "lang", "goal"] as const) if (typeof sp[k] === "string") q.set(k, sp[k]!.slice(0, 400));
    redirect(`/content/plan/studio?${q}`);
  }
  const planOn = (await loadFeatureFlags())["content.plan"] === true;
  if (!planOn) return <CalendarView />;
  const named = planViewOf(sp);
  if (!named) redirect(planViewHref(rememberedPlanView((await cookies()).get(PLAN_VIEW_COOKIE)?.value)));
  if (named === "calendar") {
    return (
      <div className="space-y-4">
        <PlanViewTabs current="calendar" />
        <CalendarView />
      </div>
    );
  }
  // P1-15: every business's own language (a RU brand writes RU); the board and the idea window start from it, never from a fixed LV
  const brandLang = Object.fromEntries(await Promise.all(s.businesses.map(async (b) => [b, brandFirstLang((await getBrand(b).catch(() => null))?.defaultLanguages)] as const))) as Record<string, PlanLang>;
  const listed = await listIdeas(s, { limit: 400 });
  // round 2: `?idea=<id>` (calendar, studio) always opens that idea, even when it is not among the first 400 of the list
  const wanted = sp.idea && !listed.some((i) => i.id === sp.idea) ? await getIdea(s, sp.idea).catch(() => null) : null;
  const ideas = await ideaViewsWithPosts(wanted ? [...listed, wanted] : listed);
  return (
    <div className="space-y-4">
      <PlanViewTabs current={named} />
      <PlanBoard
        initialIdeas={ideas} businesses={s.businesses} scope={await getScope()} today={ymd(new Date())} aiReady={await aiReady()}
        brandLang={brandLang} canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} canApprove={s.role === "owner" || s.flags.approve}
      />
    </div>
  );
}
