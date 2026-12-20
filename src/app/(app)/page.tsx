import { redirect } from "next/navigation";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { can, seesMoney } from "@/lib/auth/can";
import { fmt, dayLabel } from "@/lib/format";
import { Icon } from "@/components/ui";
import { CommandBar } from "@/components/command-bar";
import { NotConnected } from "@/components/ui/not-connected";
import { aiReady } from "@/lib/ai";
import { ownerToday } from "@/lib/today/owner";
import { digest } from "@/lib/digest";
import { adminDay } from "@/lib/today/admin";
import { myDay } from "@/lib/today/staff";
import { closeDayPlan } from "@/lib/today/close-day";
import { approvalViews, pendingApprovalsFor, type ApprovalView } from "@/lib/approvals";
import { ApprovalsBoard } from "@/components/approvals/board";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { OwnerView } from "@/components/today/owner-view";
import { AdminView } from "@/components/today/admin-view";
import { MyLeadsTodayCard } from "@/components/crm/my-leads-today";
import { myLeadsToday } from "@/lib/crm/my-leads";
import { MyDayView } from "@/components/today/my-day";
import { CloseDayScreen, type PlanDTO } from "@/components/today/close-day";
import type { Business } from "@/lib/db/schema";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { buildTodayFeed } from "@/lib/decisions/today-feed";
import { mineSummary } from "@/lib/decisions/feed";
import { FEED_GROUP_ORDER, type FeedGroup } from "@/lib/decisions/groups";

/** `?f=posts|decisions|tasks|assignments` opens that group of «Ждут вас»; the old `?f=content` = posts. */
const feedGroupParam = (f?: string): FeedGroup | undefined => (f === "content" ? "posts" : (FEED_GROUP_ORDER as readonly string[]).includes(f ?? "") ? (f as FeedGroup) : undefined);
import { holdsAuthority } from "@/lib/approvals/policy";
import { sweepApprovals } from "@/lib/approvals/service";
import { ownerLine } from "@/lib/numbers";
import { agenda } from "@/lib/overview";
import { ymd } from "@/lib/time";
import { aiStatus } from "@/lib/ai";
import { eurC } from "@/lib/numbers/format";
import { lineModel } from "@/lib/today/line";
import { loadSetup } from "@/lib/today/setup";
import { aiDay, checkedToday } from "@/lib/today/ai-day";
import { burning } from "@/lib/today/burning";
import { OwnerToday, type AiNow } from "@/components/today/owner-today";
import { t as tl } from "@/i18n";
import { initLocale } from "@/i18n/server";
import { HomeBoard, HomeComposer } from "@/components/today/content-home";
import { homeContentProps } from "@/lib/content/home-props";
import { VideoHomeCard } from "@/components/today/video-card";
import { NextActionBlock } from "@/components/home/next-action-block";
import { pickNextAction } from "@/lib/home/next-action";

export const dynamic = "force-dynamic";

/** Phone-only quick actions «Звонок / Запись|Заказ / Оплата»: the same row in the old header and in the v2 home of owner/manager. */
function QuickActions({ biz, quiet = false }: { biz: Business[]; /** v2: the one btn-primary of the first screen is «Сделать сейчас» */ quiet?: boolean }) {
  return (
    <nav aria-label={tl("today.page.bystryeDeystviya")} className={`mt-4 grid gap-2 sm:hidden ${biz.length > 1 ? "grid-cols-4" : "grid-cols-3"}`}>
      <Link href="/inbox/new" className={`${quiet ? "btn-ghost" : "btn-primary"} min-h-[56px] flex-col gap-0.5 text-small`}><Icon name="chat" className="h-5 w-5" />{tl("today.page.zvonok")}</Link>
      {biz.includes("polar") && <Link href="/bookings/new" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-small"><Icon name="drop" className="h-5 w-5" />{tl("today.page.zapis")}</Link>}
      {biz.includes("homestory") && <Link href="/orders/new" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-small"><Icon name="order" className="h-5 w-5" />{tl("today.page.zakaz")}</Link>}
      <Link href="/finance?pay=1" className="btn-ghost min-h-[56px] flex-col gap-0.5 text-small"><Icon name="euro" className="h-5 w-5" />{tl("today.page.oplata")}</Link>
    </nav>
  );
}

function greeting(d: Date) {
  const h = Number(fmt(d, "H"));
  return h < 5 ? tl("today.page.dobroyNochi") : h < 12 ? tl("today.page.dobroeUtro") : h < 18 ? tl("today.page.dobryyDen") : tl("today.page.dobryyVecher");
}

/** «Сегодня» по должности (SPEC §3.1): владелец и менеджер — решения и «горит»; администратор Polar — день; мастер, менеджер HS, SMM — «Мой день». `?close=day` — «Закрыть день». */
export default async function Today({ searchParams }: { searchParams: Promise<{ close?: string; biz?: string; f?: string; open?: string }> }) {
  await initLocale(); // язык пользователя для t(): при переходе между страницами раскладка не перерисовывается
  const [session, scope, sp] = await Promise.all([getSession(), getScope(), searchParams]);
  if (!session) redirect("/login");
  const now = new Date();
  const biz = scopeBiz(scope).filter((b) => session.businesses.includes(b));
  const first = session.name?.split(" ")[0] || tl("today.page.gleb");
  const staff = session.role === "staff";
  const admin = session.role !== "owner" && session.job === "admin" && session.businesses.includes("polar");

  if (sp.close === "day") {
    const pick: Business = sp.biz === "polar" || sp.biz === "homestory" ? sp.biz : admin || (biz.length === 1 && biz[0] === "polar") ? "polar" : "homestory";
    if (!session.businesses.includes(pick) || (pick === "polar" && !(session.role !== "staff" || session.job === "admin"))) redirect("/");
    const plan = await closeDayPlan(session, pick, now);
    const dto = JSON.parse(JSON.stringify(plan)) as PlanDTO;
    return <CloseDayScreen plan={dto} />;
  }

  // «Видео» is the key feature: its card sits on the home of everybody who may make videos (flag content.video)
  const videoCard = (await loadFeatureFlags())["content.video"] === true && biz.some((b) => can(session, "content.write", { business: b })) ? <VideoHomeCard /> : null;

  const videoCardQuiet = videoCard ? <VideoHomeCard quiet /> : null;
  const header = (
    <header>
      <div className="sub first-letter:uppercase">{dayLabel(now)}</div>
      <h1 className="h1 mt-1">{greeting(now)}, {first}</h1>
      {!staff && !admin && <QuickActions biz={biz} />}
    </header>
  );

  if (admin) {
    const [day, today] = await Promise.all([adminDay(now), ownerToday(["polar"], now)]);
    return <div className="page-wide space-y-6">{header}<AdminView day={day} endingPasses={today.facts["passes.ending"]} firstName={first} /></div>;
  }

  if (staff) {
    const d = await myDay(session, now);
    const closeBiz = session.businesses.includes("homestory") ? "homestory" : "polar";
    // SMM: the content home (SA «Главная»: composer, «Ваша работа», two lists) above the day.
    const home = session.job === "smm" ? await homeContentProps(session, scope) : null;
    if (home) return <div className="page-wide space-y-6">{header}{videoCard}{home.composer && <HomeComposer key={home.composer.scope} {...home.composer} />}<HomeBoard key={home.board.scope} {...home.board} /><div className="max-w-xl"><MyDayView day={d} closeHref={null} /></div></div>;
    return <div className="page-wide max-w-xl space-y-4">{header}<MyDayView day={d} closeHref={session.job === "smm" ? null : `/?close=day&biz=${closeBiz}`} /></div>;
  }

  const v2 = (await loadFeatureFlags())["ui.owner_v2"] === true;
  // Старый вид без `ui.owner_v2` не знает `?open=`: карточка открывается там, где она жила.
  if (!v2 && sp.open && /^[0-9a-f-]{36}$/i.test(sp.open)) redirect(`/decisions?open=${sp.open}`);
  // `ui.owner_v2` (03-spec §3): the new «Сегодня». TODO(П2): the key is added to FEATURE_DEFAULTS by П2; until then an unknown key is off.
  if (v2) {
    const day = ymd(now);
    const single = biz.length === 1 ? biz[0] : undefined;
    await sweepApprovals().catch(() => undefined); // expire what ran out, carry out batches whose undo window passed
    const owner = session.role === "owner";
    const [total, perBiz, feed, facts, ag, setup, aiD, checked, st, home] = await Promise.all([
      ownerLine(session, day, { business: single ?? "all" }),
      biz.length > 1 ? Promise.all(biz.map(async (b) => ({ biz: b, name: BIZ[b].short, data: await ownerLine(session, day, { business: b }) }))) : Promise.resolve([]),
      buildTodayFeed(session, { business: single, now }),
      ownerToday(biz, now),
      agenda(biz, now),
      owner ? loadSetup(session, now) : Promise.resolve(null),
      aiDay(now), checkedToday(now), aiStatus(now).catch(() => null), homeContentProps(session, scope),
    ]);
    // round 4: «Ждут вас N» here is the same number as the header «✓ N» and the menu badge (mineSummary), with its parts
    const waiting = await mineSummary(session, { business: single, hideUnmet: true }).then((r) => ({ total: r.total, groups: r.groups })).catch(() => undefined);
    // менеджер HomeStory: «Мои заявки сегодня» над лентой (П9, 03-spec §3.2); деньги в этом блоке не показываем
    const myLeads = session.role === "manager" && session.job === "manager" && session.businesses.includes("homestory") ? await myLeadsToday(session.userId, session.businesses.filter((b) => b === "homestory")) : null;
    const nextAction = pickNextAction(feed.cards, waiting?.total);
    const ai: AiNow = !st || !st.connected ? { kind: "off" } : st.paused ? { kind: "paused" } : !st.ready ? { kind: "exhausted", limit: eurC(st.monthlyCents) } : { kind: "ok" };
    // `?open=<id>`: полная карточка в панели справа, в том числе уже решённая (старые ссылки из Telegram приходят сюда с `/decisions`)
    let openView: ApprovalView | null = null;
    if (sp.open && /^[0-9a-f-]{36}$/i.test(sp.open)) {
      const [row] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, sp.open));
      if (row && (!row.business || session.businesses.includes(row.business))) openView = (await approvalViews(session, [row], undefined, now))[0] ?? null;
    }
    return (
      <div className="page-wide space-y-6">
        {openView && <ApprovalsBoard items={[]} extra={openView} owner={owner} />}
        <header>
          <div className="sub first-letter:uppercase">{dayLabel(now)}</div>
          <h1 className="h1 mt-1">{greeting(now)}, {first}</h1>
          <QuickActions biz={biz} quiet />
        </header>
        {(nextAction.kind === "decision" || videoCard) && <NextActionBlock action={nextAction} />}
        {/* the video card is the key feature: right under «Сделать сейчас» (when the feed is empty the block itself is the upload step) */}
        {nextAction.kind === "decision" && videoCardQuiet}
        {myLeads && <MyLeadsTodayCard data={myLeads} />}
        <OwnerToday
          line={lineModel(total, now, perBiz)} feed={feed} waiting={waiting} setup={setup} canBatch={holdsAuthority(session, {})}
          burn={burning({ overdueTasks: facts.facts["tasks.overdue"], stuckOrders: facts.facts["orders.stuck"], lateReplies: facts.facts["unanswered.late"] })}
          agenda={ag.filter((t) => t.kind !== "task" || t.at >= now)} aiDay={aiD} checked={checked} ai={ai} now={now} initialChip={feedGroupParam(sp.f)}
        />
        {home?.composer && <HomeComposer key={home.composer.scope} {...home.composer} />}
        {home && <HomeBoard key={home.board.scope} {...home.board} />}
      </div>
    );
  }

  const today = await ownerToday(biz, now, session);
  const [dg, pending] = await Promise.all([digest("daily", { biz, now, session, today }), pendingApprovalsFor(session)]);
  const views = await approvalViews(session, pending);
  const green = { green: views.filter((v) => v.green).length, total: today.facts.decisions ?? 0, groups: today.decisionGroups.map((g) => ({ label: g.label, n: g.n })) };
  const [jarvisReady, home] = await Promise.all([aiReady(), homeContentProps(session, scope)]);
  return (
    <div className="page-wide space-y-6">
      {header}
      {videoCard}
      {home?.composer && <HomeComposer key={home.composer.scope} {...home.composer} />}
      <OwnerView biz={biz} today={today} dg={dg} green={green} money={seesMoney(session) && (session.role === "owner" || session.flags.finance)} canEditGoals={session.role === "owner"} />
      {home && <HomeBoard key={home.board.scope} {...home.board} />}
      <section aria-label="Помощник">
        {jarvisReady ? <CommandBar /> : <NotConnected what={tl("today.page.assistentAi")} manualAction={tl("today.page.vseDannyeDostupnyV")} href="/settings#integrations" hrefLabel={tl("today.page.podklyuchitPomoschnika")} />}
      </section>
    </div>
  );
}
