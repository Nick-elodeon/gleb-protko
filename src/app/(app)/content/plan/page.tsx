import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import { getIdea, ideaView, ideaViewsWithPosts } from "@/lib/content/d/ideas";
import { getScope, scopeBiz } from "@/lib/scope";
import { ymd } from "@/lib/time";
import { legacyPlanHref } from "@/lib/content/wp4/plan-view";
import { latestOpenRun, latestRejectedRun, planReadinessOf, getRun, runWeekOf } from "@/lib/content/d/plan";
import { listProposals, sideIdeas } from "@/lib/content/d/plan-proposals";
import { contentCounts } from "@/lib/content/counts";
import { countsHeadline } from "@/lib/content/counts-text";
import { CalendarView } from "../calendar/calendar-view";
import { PlanScreen } from "./plan-screen";
import type { ProposalsData, Readiness } from "./proposals-block";

export const dynamic = "force-dynamic";

const BRAND_NAME = { polar: "Polar", homestory: "HomeStory" } as const;

/**
 * «План» (round 8, owner 14.12): ONE view — the calendar with only what is accepted, and «Предложения ИИ на неделю» under it.
 * The old views are gone; their addresses still work: `?view=ideas`, `?pl=list`, `?wk=`, `?g=`, `?run=` open the calendar (on that
 * week when the address names one), `?idea=<id>` opens the idea's window over the calendar on the idea's week.
 */
export default async function PlanPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : sp[k]) as string | undefined;
  const s = await requireSession("viewer");
  // the old home hand-off `/content/plan?build=1&goal&biz&lang` now lives in the studio (it validates and prefills; nothing starts by itself)
  if (one("build") === "1") {
    const q = new URLSearchParams({ build: "1" });
    for (const k of ["biz", "lang", "goal"] as const) if (typeof one(k) === "string") q.set(k, one(k)!.slice(0, 400));
    redirect(`/content/plan/studio?${q}`);
  }
  const planOn = (await loadFeatureFlags())["content.plan"] === true;
  if (!planOn) return <CalendarView />;

  // the addresses of the removed views («Идеи недели», «Список идей», a plan run, an idea on another week) land on the one calendar view
  const runId = one("run");
  const runFrom = runId && /^[0-9a-f-]{36}$/i.test(runId) ? await getRun(s, runId).then((r) => runWeekOf(r).from).catch(() => null) : null;
  const ideaId = one("idea");
  const ideaDate = ideaId && !one("date") && /^[0-9a-f-]{36}$/i.test(ideaId) ? await getIdea(s, ideaId).then((i) => ideaView(i).date).catch(() => null) : null;
  const legacy = legacyPlanHref(sp, { runFrom, ideaDate });
  if (legacy) redirect(legacy);

  const biz = scopeBiz(await getScope());
  const canWrite = biz.some((b) => can(s, "content.write", { business: b }));
  const json = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  // incident 14.12: what the block says comes WITH the page (its first paint is final, nothing jumps under the cursor)
  const [proposals, open, rejected, side, readiness] = await Promise.all([
    listProposals(s).then(async (p) => ({ runs: p.runs, ideas: await ideaViewsWithPosts(p.ideas) })).catch(() => ({ runs: [], ideas: [] })),
    latestOpenRun(s).then((v) => (v ? json({ ...v, ideas: [] }) : null)).catch(() => null),
    latestRejectedRun(s).catch(() => null),
    sideIdeas(s).then(async (x) => ({ undated: await ideaViewsWithPosts(x.undated), dropped: x.dropped.map(ideaView) })).catch(() => ({ undated: [], dropped: [] })),
    canWrite ? Promise.all(s.businesses.map(async (b) => [b, await planReadinessOf(b)] as const)).then((l) => json(Object.fromEntries(l)) as Readiness).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  const initial = json({ ...proposals, open, rejected }) as unknown as ProposalsData;
  const cc = await contentCounts(biz).catch(() => null);
  return (<>
    {cc && <p className="mb-3 text-sm text-muted" data-testid="content-counts">{countsHeadline(cc)}</p>}
    <PlanScreen brands={biz.map((slug) => ({ slug, name: BRAND_NAME[slug] }))} canCreate={canWrite} canWrite={canWrite}
      canApprove={s.role === "owner" || s.flags.approve} today={ymd(new Date())}
      nowTime={new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date())}
      initial={initial} initialSide={json(side)} readiness={readiness} />
  </>);
}
