import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";
import type { Business } from "@/lib/db/schema";
import { marketingScope } from "@/lib/marketing/scope";
import { MarketingHeader } from "@/components/marketing/header";
import { BIZ } from "@/lib/scope";
import { ymd } from "@/lib/time";
import { BOARD_PERIODS, loadBoard, type BoardPeriod } from "@/lib/ads/board/load";
import { Actions, BOARD_TABS, BoardTabs, Creatives, How, Overview, PeriodBar, Proposals, type BoardTab } from "@/components/marketing/ads-board/view";
import { LaunchForm, LaunchList } from "@/components/marketing/launch-form";
import { listLaunches } from "@/lib/ads/launch/service";
import { loadLaunchSection } from "@/lib/ads/launch/view";
import { loadCompetitorsScreen } from "@/lib/competitors/view";
import { RadarTab } from "@/components/marketing/competitors/view";

export const dynamic = "force-dynamic";

/**
 * «Реклама» как в Social Assist: Обзор (итог, путь от показа до результата, графики), Креативы, Как работает, Что сделать, Предложения,
 * Конкуренты (библиотека рекламы Meta), Новая кампания (через «Решения», создаётся на паузе). Всегда ОДИН бизнес: Polar и HomeStory не смешиваются.
 */
export default async function AdsBoardPage({ searchParams }: { searchParams: Promise<{ biz?: string; tab?: string; p?: string; from?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const allowed = ms.biz.filter((b) => s.businesses.includes(b) && can(s, "ads.read", { business: b }));
  if (!allowed.length) redirect("/marketing");
  const business: Business = ms.scope !== "all" && allowed.includes(ms.scope) ? ms.scope : allowed[0]!;
  const tab: BoardTab = (BOARD_TABS.map((t) => t.v) as string[]).includes(sp.tab ?? "") ? (sp.tab as BoardTab) : "overview";
  const period: BoardPeriod = sp.p && sp.p in BOARD_PERIODS ? (sp.p as BoardPeriod) : "30";
  const today = ymd(new Date());
  const b = await loadBoard(business, period, today);
  const others = allowed.filter((x) => x !== business);
  let body;
  if (tab === "overview") body = <Overview b={b} />;
  else if (tab === "creatives") body = <Creatives b={b} />;
  else if (tab === "how") body = <How b={b} />;
  else if (tab === "actions") body = <Actions b={b} />;
  else if (tab === "proposals") body = <Proposals b={b} />;
  else if (tab === "competitors") {
    if (s.features?.["ads.competitors"] !== true || !can(s, "competitors.read", { business })) body = <p className="text-sm text-muted">Раздел конкурентов выключен или недоступен.</p>;
    else {
      const sc = await loadCompetitorsScreen(s, { scope: business, biz: [business], options: [], replaced: false, isAll: false }, { v: "radar" }, today);
      const bv = sc.businesses[0];
      body = bv ? <div className="space-y-2"><RadarTab b={bv} sc={sc} /><Link className="btn-ghost min-h-11" href={`/marketing/competitors?biz=${business}`}>Все данные о конкурентах</Link></div> : null;
    }
  } else {
    if (!can(s, "ads.propose", { business })) body = <p className="text-sm text-muted">Готовить рекламу могут владелец и менеджер этого бизнеса.</p>;
    else {
      const flags = await loadFeatureFlags();
      const sec = await loadLaunchSection(s, business, await listLaunches(s, [business]), flags["ads.actions"] === true);
      const src = sp.from ? b.meta.get(sp.from) : null;
      const prefill = src ? { primaryText: src.body ?? "", headline: src.title ?? "", note: `Заполнено по объявлению «${src.name}». Проверьте текст и выберите картинку.` } : null;
      body = <div className="space-y-3"><LaunchList rows={sec.rows} /><LaunchForm setup={sec.setup} posts={sec.posts} drafts={sec.drafts} today={today} preDraft={null} prePost={null} prefill={prefill} /></div>;
    }
  }
  return (
    <>
      <MarketingHeader ms={ms} title={`Реклама ${BIZ[business]?.name ?? business}`} sub="Данные Meta из кабинета этого бизнеса."
        actions={others.length ? <>{others.map((o) => <Link key={o} className="btn-ghost" href={`?biz=${o}&tab=${tab}&p=${period}`}>{BIZ[o]?.name ?? o}</Link>)}</> : undefined} />
      <div className="space-y-4">
        <PeriodBar b={b} tab={tab} />
        <BoardTabs tab={tab} biz={business} p={period} actions={b.actions.filter((a) => a.kind !== "waitForData").length} />
        {body}
      </div>
    </>
  );
}
