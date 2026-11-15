import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getScope } from "@/lib/scope";
import { dm } from "@/lib/time";
import { decisionsFeed, decisionsTabCounts, type DecisionItem, type DecisionTab } from "@/lib/decisions/feed";
import { PageHeader, Tabs } from "@/components/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { OutboxCard } from "@/components/tasks/outbox";
import { NotificationRow, ReviewRow, type RowItem } from "./_components/items";

export const dynamic = "force-dynamic";

type SP = { tab?: string; kind?: string; task?: string };
const TABS: DecisionTab[] = ["mine", "mentions", "all", "resolved"];
const KIND_LABEL: Record<string, string> = { outbox: "Отправить вручную", review: "Проверить задачу", mention: "Упоминания", assignment: "Назначения" };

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
  const filters = { kind: sp.kind && KIND_LABEL[sp.kind] ? sp.kind : undefined, business: scope === "all" ? undefined : scope };
  const [items, counts] = await Promise.all([decisionsFeed(session, tab, filters), decisionsTabCounts(session, { business: filters.business })]);
  const now = new Date();
  const q = (t: DecisionTab) => `?tab=${t}${filters.kind ? `&kind=${filters.kind}` : ""}`;
  const outbox = items.filter((i) => i.kind === "outbox");
  const reviews = items.filter((i) => i.kind === "review");
  const mentions = items.filter((i) => i.kind === "mention" || i.kind === "assignment");
  const info = items.filter((i) => i.kind === "info");
  const hl = sp.task ?? null;

  const section = (title: string, n: number, body: React.ReactNode, hint?: string) => n > 0 && (
    <section className="space-y-2">
      <h2 className="flex items-baseline gap-2 px-1 text-sm font-semibold">{title} <span className="num font-normal text-muted">{n}</span></h2>
      {hint && <p className="px-1 text-sm text-muted">{hint}</p>}
      {body}
    </section>
  );

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Решения" sub="Всё, что ждёт вашего решения: отправить вручную, проверить задачу, ответить на упоминание." />
      <Tabs active={q(tab)} items={[
        { href: q("mine"), label: "Ждут меня", count: counts.mine },
        { href: q("mentions"), label: "Упоминания и назначения", count: counts.mentions },
        { href: q("all"), label: "Все" },
        { href: q("resolved"), label: "Решено" },
      ]} />
      {filters.kind && (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <span className="rounded-full bg-stone-2 px-2.5 py-1 font-medium">Тип: {KIND_LABEL[filters.kind]}</span>
          <a href={`?tab=${tab}`} className="font-semibold text-primary hover:underline">Показать все типы</a>
        </p>
      )}
      {items.length === 0 ? (
        tab === "resolved"
          ? <EmptyState type="first" title="Пока ничего не решено" text="Здесь 30 дней истории: что отправлено, проверено и отмечено." />
          : filters.kind
            ? <EmptyState type="filtered" text="Других решений этого типа нет." action={<a className="btn-ghost min-h-[44px]" href={`?tab=${tab}`}>Все типы</a>} />
            : <EmptyState type="done" title="Всё решено ✓" text={tab === "mentions" ? "Новых упоминаний и назначений нет." : "Сюда попадут сообщения для ручной отправки, задачи на проверку и упоминания."} />
      ) : tab === "resolved" ? (
        <ul className="card divide-y divide-line">{items.map((i) => i.kind === "outbox"
          ? <li key={i.id} className="flex flex-wrap items-baseline gap-x-3 px-4 py-3 text-sm"><span className="font-medium">Отправлено: {i.title}</span><span className="text-xs text-muted">{i.resolvedAt ? dm(i.resolvedAt, true) : ""}</span></li>
          : <NotificationRow key={i.id} it={row(i)} resolved />)}</ul>
      ) : (
        <div className="space-y-6">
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
          {section("Проверить задачу", reviews.length, <ul className="card divide-y divide-line">{reviews.map((i) => <ReviewRow key={i.id} it={row(i)} />)}</ul>)}
          {section("Упоминания и назначения", mentions.length, <ul className="card divide-y divide-line">{mentions.map((i) => <NotificationRow key={i.id} it={row(i)} />)}</ul>)}
          {section("Для сведения", info.length, <ul className="card divide-y divide-line">{info.map((i) => <NotificationRow key={i.id} it={row(i)} />)}</ul>)}
        </div>
      )}
    </div>
  );
}
