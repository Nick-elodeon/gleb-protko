import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getScope } from "@/lib/scope";
import { dm } from "@/lib/time";
import { decisionsFeed, decisionsTabCounts, type DecisionItem, type DecisionTab } from "@/lib/decisions/feed";
import { PageHeader, Tabs } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { OutboxCard } from "@/components/tasks/outbox";
import { NotificationRow, ReviewRow, type RowItem } from "./_components/items";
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
const TABS: DecisionTab[] = ["mine", "mentions", "all", "resolved", "expired"];
const FEED_KINDS: Record<string, string> = { outbox: "Отправить вручную", review: "Проверить задачу", mention: "Упоминания", assignment: "Назначения", approval: "Решения", failure: "Сбои автоматики", ai_step: "Шаг для вас" };
/** A feed kind, or an approval kind such as `post.publish` (the old «Согласование постов» redirects there). */
const kindLabel = (k: string | undefined): string | null => {
  if (!k) return null;
  if (FEED_KINDS[k]) return FEED_KINDS[k];
  return (KNOWN_KINDS as readonly string[]).includes(k) ? kindSpec(k).label : null;
};

const row = (i: DecisionItem): RowItem => ({
  id: i.id, kind: i.kind, title: i.title, body: i.body, at: i.at.toISOString(), href: i.href, actorName: i.actorName,
  notificationId: i.notificationId, taskId: i.entity?.type === "task" ? i.entity.id : undefined, actions: i.actions,
  resolvedAt: i.resolvedAt ? i.resolvedAt.toISOString() : null, overdue: i.overdue,
});

/** «Решения» v1 (SPEC §3.2): Ждут меня · Упоминания и назначения · Все · Решено. `?kind=outbox` — бывшее «К отправке». */
export default async function Decisions({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const session = await getSession();
  if (!session) redirect("/login");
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
  const feed = v2 ? await buildTodayFeed(session, { business: filters.business, now }) : null;
  const batches = tab === "mine" ? (await openBatches(session)).map((b) => ({ batchKey: b.batchKey, count: b.count, undoUntil: b.undoUntil.toISOString() })) : [];
  const policy = owner && tab === "mine" ? await getApprovalPolicy() : null;
  const team = policy ? await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.active, true)) : [];

  const section = (title: string, n: number, body: React.ReactNode, hint?: string) => n > 0 && (
    <section className="space-y-2">
      <h2 className="flex items-baseline gap-2 px-1 text-sm font-semibold">{title} <span className="num font-normal text-muted">{n}</span></h2>
      {hint && <p className="px-1 text-sm text-muted">{hint}</p>}
      {body}
    </section>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Решения" sub="Всё, что ждёт вашего решения: утвердить, отправить вручную, проверить задачу, ответить на упоминание." />
      <Tabs active={q(tab)} items={[
        { href: q("mine"), label: "Ждут меня", count: counts.mine },
        { href: q("mentions"), label: "Упоминания и назначения", count: counts.mentions },
        { href: q("all"), label: "Все" },
        { href: q("resolved"), label: "Решено" },
        { href: q("expired"), label: "Истекло" },
      ]} />
      {filters.kind && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-full bg-stone-2 px-2.5 py-1 font-medium">Тип: {kindLabel(filters.kind)}</span>
          <a href={`?tab=${tab}`} className="font-semibold text-primary hover:underline">Показать все типы</a>
        </p>
      )}
      {items.length === 0 ? (
        tab === "resolved"
          ? <EmptyState type="first" title="Пока ничего не решено" text="Здесь 30 дней истории: что отправлено, проверено и отмечено." />
          : filters.kind
            ? <EmptyState type="filtered" text="Других решений этого типа нет." action={<a className="btn-ghost min-h-[44px]" href={`?tab=${tab}`}>Все типы</a>} />
            : tab === "expired" ? <EmptyState type="done" title="Ничего не истекло" text="Решения, которые никто не принял вовремя, появятся здесь с причиной. Они не выполняются." />
              : <EmptyState type="done" title="Всё решено ✓" text={tab === "mentions" ? "Новых упоминаний и назначений нет." : "Следующее: сводка завтра в 08:00."} />
      ) : tab === "expired" ? (
        <ApprovalsBoard items={approvals} mode="expired" owner={owner} extra={extra} />
      ) : tab === "resolved" ? (
        <div className="space-y-6">
        {approvals.length > 0 && <ApprovalsBoard items={approvals} mode="decided" owner={owner} extra={extra} />}
        <ul className="card divide-y divide-line">{items.filter((i) => i.kind !== "approval").map((i) => i.kind === "outbox"
          ? <li key={i.id} className="flex flex-wrap items-baseline gap-x-3 px-4 py-3 text-sm"><span className="font-medium">Отправлено: {i.title}</span><span className="text-xs text-muted">{i.resolvedAt ? dm(i.resolvedAt, true) : ""}</span></li>
          : <NotificationRow key={i.id} it={row(i)} resolved />)}</ul>
        </div>
      ) : (
        <div className="space-y-6">
          {section("Сбои автоматики (только вам)", failures.length, <ul className="card divide-y divide-line">{failures.map((i) => <FailureRow key={i.id} it={{ id: i.id, title: i.title, body: i.failure!.body, at: i.at.toISOString(), href: i.href, retry: i.failure!.retry, source: i.failure!.source }} />)}</ul>)}
          {feed
            ? <>
                {batches.length > 0 && <ApprovalsBoard items={[]} mode="pending" owner={owner} openBatches={batches} />}
                {feed.cards.length > 0 && <TodayFeed feed={{ cards: feed.cards, counts: feed.counts, safe: feed.safe }} canBatch={holdsAuthority(session, {})} expandAll />}
              </>
            : (approvals.length > 0 || batches.length > 0 || extra) && <ApprovalsBoard items={approvals} mode="pending" owner={owner} openBatches={batches} extra={extra} />}
          {section("Отправить вручную (канал не подключён)", outbox.length, (
            <ul className="space-y-3">
              {outbox.map((i) => (
                <OutboxCard key={i.id} it={{
                  id: i.entity!.id, title: i.title, draft: i.outbox?.draft ?? "", channel: i.outbox?.channel ?? null, contactId: i.outbox?.contactId ?? null,
                  name: i.outbox?.name ?? null, phone: i.outbox?.phone ?? null, email: i.outbox?.email ?? null,
                  dueLabel: i.dueAt ? `до ${dm(i.dueAt, true)}` : null, overdue: !!i.dueAt && i.dueAt < now, highlight: i.entity!.id === hl,
                }} />
              ))}
            </ul>
          ), "Тексты готовы. Скопируйте или откройте WhatsApp, отправьте и нажмите «Отправлено».")}
          {section("Шаг для вас", aiSteps.length, <ul className="card divide-y divide-line">{aiSteps.map((i) => <NotificationRow key={i.id} it={row(i)} />)}</ul>)}
          {section("Проверить задачу", reviews.length, <ul className="card divide-y divide-line">{reviews.map((i) => <ReviewRow key={i.id} it={row(i)} />)}</ul>)}
          {section("Упоминания и назначения", mentions.length, <ul className="card divide-y divide-line">{mentions.map((i) => <NotificationRow key={i.id} it={row(i)} />)}</ul>)}
          {section("Для сведения", info.length, <ul className="card divide-y divide-line">{info.map((i) => <NotificationRow key={i.id} it={row(i)} />)}</ul>)}
        </div>
      )}
      {policy && <div className="mt-8"><PolicyForm policy={policy} users={team} /></div>}
    </div>
  );
}
