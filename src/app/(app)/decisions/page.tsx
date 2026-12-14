import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getScope } from "@/lib/scope";
import { dm } from "@/lib/time";
import { decisionsFeed, decisionsTabCounts, groupKey, type DecisionItem, type DecisionTab } from "@/lib/decisions/feed";
import { FEED_GROUP_ORDER, feedGroupOf, groupCounts, type FeedGroup } from "@/lib/decisions/groups";
import { groupTitle, waitingLine } from "@/lib/decisions/waiting-text";
import { PageHeader, Tabs } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { OutboxCard } from "@/components/tasks/outbox";
import { NotificationRow, ReviewRow, type RowItem } from "./_components/items";
import { ThreadsLine } from "./_components/quick";
import { threadsAwaitingCount } from "@/lib/content/threads-awaiting";
import { sweepApprovals, getApprovalPolicy, kindSpec, KNOWN_KINDS, openBatches, approvalViews, type ApprovalView } from "@/lib/approvals";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { ApprovalsBoard } from "@/components/approvals/board";
import { FailureRow } from "@/components/approvals/failures";
import { PolicyForm } from "@/components/approvals/policy-form";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { buildTodayFeed } from "@/lib/decisions/today-feed";
import { holdsAuthority } from "@/lib/approvals/policy";
import { TodayFeed } from "@/components/today/today-feed";

export const dynamic = "force-dynamic";

type SP = { tab?: string; kind?: string; task?: string; open?: string };
import { decisionsRedirect } from "@/lib/decisions/redirect";
import { t as tl } from "@/i18n";
import { initLocale } from "@/i18n/server";
const TABS: DecisionTab[] = ["mine", "mentions", "all", "resolved", "expired"];
const FEED_KINDS: Record<string, string> = { get outbox() { return tl("decisions.common.otpravitVruchnuyu"); }, get review() { return tl("decisions.decisions.proveritZadachu"); }, get mention() { return tl("decisions.decisions.upominaniya"); }, get assignment() { return tl("decisions.decisions.naznacheniya"); }, get approval() { return tl("decisions.decisions.resheniya"); }, get failure() { return tl("decisions.decisions.sboiAvtomatiki"); }, get ai_step() { return tl("decisions.decisions.shagDlyaVas"); } };
/** A feed kind, or an approval kind such as `post.publish` (the old «Согласование постов» redirects there). */
const kindLabel = (k: string | undefined): string | null => {
  if (!k) return null;
  if (FEED_KINDS[k]) return FEED_KINDS[k];
  return (KNOWN_KINDS as readonly string[]).includes(k) ? kindSpec(k).label : null;
};

const row = (i: DecisionItem): RowItem => ({
  id: i.id, kind: i.kind, title: i.title, body: i.body, at: i.at.toISOString(), href: i.href, actorName: i.actorName,
  notificationId: i.notificationId, taskId: i.entity?.type === "task" ? i.entity.id : undefined, actions: i.actions,
  resolvedAt: i.resolvedAt ? i.resolvedAt.toISOString() : null, overdue: i.overdue, count: i.count, dueAt: i.dueAt ? i.dueAt.toISOString() : null,
});

/** «Решения» v1 (SPEC §3.2): Ждут меня · Упоминания и назначения · Все · Решено. `?kind=outbox` — бывшее «К отправке». */
export default async function Decisions({ searchParams }: { searchParams: Promise<SP> }) {
  await initLocale(); // язык пользователя для t(): при переходе между страницами раскладка не перерисовывается
  const sp = await searchParams;
  const session = await getSession();
  if (!session) redirect("/login");
  // round 7: «Упоминания и назначения» was a second place for the «Назначения» group of «Ждут вас»: one place now (old links land there)
  if (sp.tab === "mentions") redirect(`/decisions${sp.kind ? `?kind=${encodeURIComponent(sp.kind)}` : ""}`);
  const tab: DecisionTab = (TABS as string[]).includes(sp.tab ?? "") ? (sp.tab as DecisionTab) : "mine";
  const scope = await getScope();
  const flagV2 = (await loadFeatureFlags())["ui.owner_v2"] === true;
  // Фаза B: ссылка с `open` ведёт на главную, где карточка открывается в панели (без лишних запросов к ленте)
  if (flagV2 && sp.open) { const to = decisionsRedirect(sp, 0); if (to) redirect(to); }
  // `ui.owner_v2`: «Ждут меня» shows the same feed as «Сегодня» (03-spec §4.2). `?open=<id>` still opens the full card (code dialogs live there).
  // TODO(П2): the key is added to FEATURE_DEFAULTS by П2; until then an unknown key is off.
  const v2 = flagV2 && tab === "mine" && !sp.open && !sp.kind;
  const filters = { kind: kindLabel(sp.kind) ? sp.kind : undefined, business: scope === "all" ? undefined : scope, hideUnmet: v2 };
  await sweepApprovals().catch(() => undefined); // expire what ran out, carry out batches whose undo window passed
  const [items, counts] = await Promise.all([decisionsFeed(session, tab, filters), decisionsTabCounts(session, { business: filters.business, hideUnmet: v2 })]);
  const now = new Date();
  // Всё, что решается только здесь (не карточки решений): пока оно есть, страница остаётся; нет — главная лента та же самая
  if (v2) { const to = decisionsRedirect(sp, items.filter((i) => i.kind !== "approval").length); if (to) redirect(to); }
  const q = (t: DecisionTab) => `?tab=${t}${filters.kind ? `&kind=${filters.kind}` : ""}`;
  const outbox = items.filter((i) => i.kind === "outbox");
  const reviews = items.filter((i) => i.kind === "review");
  const mentions = items.filter((i) => i.kind === "mention" || i.kind === "assignment");
  const info = items.filter((i) => i.kind === "info");
  const aiSteps = items.filter((i) => i.kind === "ai_step");
  const approvals = items.filter((i) => i.kind === "approval" && i.approval).map((i) => i.approval!);
  const failures = items.filter((i) => i.kind === "failure" && i.failure);
  const hl = sp.task ?? null;
  const owner = session.role === "owner";
  // A notification can point at an approval that is already decided: still open it in the panel.
  let extra: ApprovalView | null = null;
  if (sp.open && /^[0-9a-f-]{36}$/i.test(sp.open) && !approvals.some((a) => a.id === sp.open)) {
    const [row] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, sp.open));
    if (row && (!row.business || session.businesses.includes(row.business))) extra = (await approvalViews(session, [row]))[0] ?? null;
  }
  const threadsWaiting = tab === "mine" && !filters.kind ? await threadsAwaitingCount(session.businesses.filter((b) => !filters.business || b === filters.business)).catch(() => 0) : 0;
  const feed = v2 ? await buildTodayFeed(session, { business: filters.business, now, returnTo: "/decisions" }) : null;
  const batches = tab === "mine" ? (await openBatches(session)).map((b) => ({ batchKey: b.batchKey, count: b.count, undoUntil: b.undoUntil.toISOString() })) : [];
  const policy = owner && tab === "mine" ? await getApprovalPolicy() : null;
  const team = policy ? await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.active, true)) : [];

  /**
   * Round 6: the rows that are not approval cards go into the SAME groups as the cards (groups.ts) — one heading per group, the
   * counts of the header sheet, the chips and the title are the same rows: «Задачи (7)» = the data card + failures + «Отправить
   * вручную» + steps for you; «Решения» = decisions + «Проверить задачу»; «Назначения» = mentions and assignments.
   */
  const outboxNode = outbox.length > 0 && (
    <div className="space-y-2">
      <p className="px-1 text-sm text-muted">{tl("decisions.decisions.tekstyGotovySkopiruyteIli")}</p>
      <ul className="space-y-3">
        {outbox.map((i) => (
          <OutboxCard key={i.id} it={{
            id: i.entity!.id, title: i.title, draft: i.outbox?.draft ?? "", channel: i.outbox?.channel ?? null, contactId: i.outbox?.contactId ?? null,
            name: i.outbox?.name ?? null, phone: i.outbox?.phone ?? null, email: i.outbox?.email ?? null,
            dueLabel: i.dueAt ? tl("decisions.decisions.do", { dueAt: dm(i.dueAt, true) }) : null, overdue: !!i.dueAt && i.dueAt < now, highlight: i.entity!.id === hl,
          }} />
        ))}
      </ul>
    </div>
  );
  const extrasAll: Partial<Record<FeedGroup, { n: number; node: React.ReactNode }>> = {
    decisions: { n: reviews.length, node: reviews.length > 0 && <ul className="card divide-y divide-line">{reviews.map((i) => <ReviewRow key={i.id} it={row(i)} />)}</ul> },
    tasks: { n: failures.length + outbox.length + aiSteps.length, node: (
      <div className="space-y-3">
        {failures.length > 0 && <ul className="card divide-y divide-line">{failures.map((i) => <FailureRow key={i.id} it={{ id: i.id, title: i.title, body: i.failure!.body, at: i.at.toISOString(), href: i.href, retry: i.failure!.retry, source: i.failure!.source }} />)}</ul>}
        {aiSteps.length > 0 && <ul className="card divide-y divide-line">{aiSteps.map((i) => <NotificationRow key={i.id} it={row(i)} />)}</ul>}
        {outboxNode}
      </div>
    ) },
    assignments: { n: mentions.length + info.length, node: mentions.length + info.length > 0 && <ul className="card divide-y divide-line">{[...mentions, ...info].map((i) => <NotificationRow key={i.id} it={row(i)} />)}</ul> },
  };
  const extras = Object.fromEntries(Object.entries(extrasAll).filter(([, v]) => v.n > 0)) as Partial<Record<FeedGroup, { n: number; node: React.ReactNode }>>;

  return (
    <div className="mx-auto max-w-3xl">
      {/* round 4: the page is «Ждут вас»; its number and parts are the header «✓ N» and the menu badge (one definition: mineSummary) */}
      {/* round 9: the heading names what is shown — «Ждут вас · План контента» on a filtered list */}
      <PageHeader title={filters.kind ? `${tl("decisions.waiting.title")} · ${kindLabel(filters.kind)}` : tl("decisions.waiting.title")} sub={tab === "mine" && !filters.kind ? `${waitingLine(counts.mine, groupCounts(items.map(groupKey)))}. ${tl("decisions.waiting.sub")}` : tl("decisions.decisions.vseChtoZhdetVashego")} />
      <Tabs active={q(tab)} items={[
        { href: q("mine"), label: tl("decisions.common.zhdutMenya"), count: counts.mine },
        { href: q("all"), label: tl("decisions.decisions.vse") },
        { href: q("resolved"), label: tl("decisions.decisions.resheno") },
        { href: q("expired"), label: tl("decisions.decisions.isteklo") },
      ]} />
      {threadsWaiting > 0 && <ThreadsLine n={threadsWaiting} />}
      {filters.kind && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-full bg-stone-2 px-2.5 py-1 font-medium">{tl("decisions.decisions.tip")}{kindLabel(filters.kind)}</span>
          <a href={`?tab=${tab}`} className="font-semibold text-primary hover:underline">{tl("decisions.decisions.pokazatVseTipy")}</a>
        </p>
      )}
      {items.length === 0 ? (
        tab === "resolved"
          ? <EmptyState type="first" title={tl("decisions.decisions.pokaNichegoNeResheno")} text={tl("decisions.decisions.zdesDneyIstoriiChto")} />
          : filters.kind
            ? <EmptyState type="filtered" text={tl("decisions.decisions.drugihResheniyEtogoTipa")} action={<a className="btn-ghost min-h-[44px]" href={`?tab=${tab}`}>{tl("decisions.decisions.vseTipy")}</a>} />
            : tab === "expired" ? <EmptyState type="done" title={tl("decisions.decisions.nichegoNeIsteklo")} text={tl("decisions.decisions.resheniyaKotoryeNiktoNe")} />
              : <EmptyState type="done" title={tl("decisions.common.vseResheno")} text={tab === "mentions" ? tl("decisions.decisions.novyhUpominaniyINaznacheniy") : tl("decisions.oneByOne.sleduyuscheeSvodkaZavtraV")} />
      ) : tab === "expired" ? (
        <ApprovalsBoard items={approvals} mode="expired" owner={owner} extra={extra} />
      ) : tab === "resolved" ? (
        <div className="space-y-6">
        {approvals.length > 0 && <ApprovalsBoard items={approvals} mode="decided" owner={owner} extra={extra} />}
        <ul className="card divide-y divide-line">{items.filter((i) => i.kind !== "approval").map((i) => i.kind === "outbox"
          ? <li key={i.id} className="flex flex-wrap items-baseline gap-x-3 px-4 py-3 text-sm"><span className="font-medium">{tl("decisions.decisions.otpravleno", { title: i.title })}</span><span className="text-xs text-muted">{i.resolvedAt ? dm(i.resolvedAt, true) : ""}</span></li>
          : <NotificationRow key={i.id} it={row(i)} resolved />)}</ul>
        </div>
      ) : (
        <div className="space-y-6">
          {feed
            ? <>
                {batches.length > 0 && <ApprovalsBoard items={[]} mode="pending" owner={owner} openBatches={batches} />}
                {(feed.cards.length > 0 || Object.keys(extras).length > 0) && <TodayFeed feed={{ cards: feed.cards, counts: feed.counts, safe: feed.safe }} canBatch={holdsAuthority(session, {})} expandAll inList extras={extras} />}
              </>
            : <>
                {(approvals.length > 0 || batches.length > 0 || extra) && <ApprovalsBoard items={approvals} mode="pending" owner={owner} openBatches={batches} extra={extra} />}
                {FEED_GROUP_ORDER.filter((g) => extras[g]).map((g) => (
                  <section key={g} className="space-y-2" data-group={g}>
                    <h2 className="px-1 text-sm font-semibold">{groupTitle(g, extras[g]!.n + approvals.filter((a) => feedGroupOf({ kind: "approval", approvalKind: a.kind }) === g).length)}</h2>
                    {extras[g]!.node}
                  </section>
                ))}
              </>}
        </div>
      )}
      {policy && <div className="mt-8"><PolicyForm policy={policy} users={team} /></div>}
    </div>
  );
}
