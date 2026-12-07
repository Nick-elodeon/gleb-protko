import Link from "next/link";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { ideaViewsWithPosts, listIdeas } from "@/lib/content/d/ideas";
import { aiReady } from "@/lib/ai";
import { getBrand } from "@/lib/posts";
import { getScope } from "@/lib/scope";
import { ymd } from "@/lib/time";
import { PlanBoard } from "./plan-board";
import { CalendarView } from "../calendar/calendar-view";

export const dynamic = "force-dynamic";

const VIEWS = [{ id: "plan", label: "План" }, { id: "calendar", label: "Календарь" }] as const;

/** `?view=calendar` — неделя с постами и слотами (бывший `/content/calendar`). Без флага плана «План» показывает календарь: страница не пустая. */
export default async function PlanPage({ searchParams }: { searchParams: Promise<{ view?: string; w?: string; build?: string; goal?: string; biz?: string; lang?: string }> }) {
  const sp = await searchParams;
  const s = await requireSession("viewer");
  const planOn = (await loadFeatureFlags())["content.plan"] === true;
  if (sp.view === "calendar" || !planOn) {
    return (
      <div className="space-y-4">
        {planOn && (
          <nav aria-label="Вид" className="flex gap-1.5">
            {VIEWS.map((v) => <Link key={v.id} href={v.id === "plan" ? "/content/plan" : "/content/plan?view=calendar"} aria-current={v.id === "calendar" ? "page" : undefined} className={`chip-btn chip border px-3 py-1.5 ${v.id === "calendar" ? "border-primary bg-primary text-white" : "border-line bg-white"}`}>{v.label}</Link>)}
          </nav>
        )}
        <CalendarView sp={sp} />
      </div>
    );
  }
  // the language of a new plan: the brand default (lv for both brands); with two businesses in the scope — lv
  const only = s.businesses.length === 1 ? await getBrand(s.businesses[0]!).catch(() => null) : null;
  const first = only?.defaultLanguages?.[0];
  const defaultLanguage = first === "ru" || first === "en" ? first : "lv";
  const ideas = await ideaViewsWithPosts(await listIdeas(s, { limit: 400 }));
  // Home composer «Контент-план»: the goal, the business (one of the person's) and the language of the plan.
  const buildBiz: "polar" | "homestory" | null = sp.build === "1" && (sp.biz === "polar" || sp.biz === "homestory") && s.businesses.includes(sp.biz) ? sp.biz : null;
  const buildLang: "lv" | "ru" | "en" = sp.lang === "ru" || sp.lang === "en" ? sp.lang : "lv";
  const initialBuild = buildBiz ? { business: buildBiz, language: buildLang, goal: (sp.goal ?? "").slice(0, 400) } : null;
  return (
    <div className="space-y-4">
      <nav aria-label="Вид" className="flex gap-1.5">
        {VIEWS.map((v) => <Link key={v.id} href={v.id === "plan" ? "/content/plan" : "/content/plan?view=calendar"} aria-current={v.id === "plan" ? "page" : undefined} className={`chip-btn chip border px-3 py-1.5 ${v.id === "plan" ? "border-primary bg-primary text-white" : "border-line bg-white"}`}>{v.label}</Link>)}
      </nav>
    <PlanBoard
      initialIdeas={ideas} businesses={s.businesses} scope={await getScope()} today={ymd(new Date())} aiReady={await aiReady()}
      defaultLanguage={defaultLanguage} initialBuild={initialBuild} canWrite={s.businesses.some((b) => can(s, "content.write", { business: b }))} canApprove={s.role === "owner" || s.flags.approve}
    />
    </div>
  );
}
