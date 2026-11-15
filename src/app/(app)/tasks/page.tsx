import Link from "next/link";
import clsx from "clsx";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { dayBounds } from "@/lib/overview";
import { dm } from "@/lib/time";
import { isUuid } from "@/lib/http";
import { getSession } from "@/lib/auth";
import { scopeQuery } from "@/lib/auth/can";
import { PageHeader, Tabs } from "@/components/ui";
import { TaskCheck } from "@/components/crm/forms";
import { NewTask } from "@/components/tasks/new-task";
import { OutboxCard } from "@/components/tasks/outbox";
import { Postpone } from "@/components/tasks/task-row";

export const dynamic = "force-dynamic";

type SP = { view?: string; tab?: string; new?: string; task?: string };

export default async function Tasks({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const view = sp.tab === "outbox" ? "outbox" : sp.view === "done" || sp.view === "overdue" ? sp.view : "open";
  const scope = await getScope();
  const biz = scopeBiz(scope);
  const t = schema.tasks;
  const session = await getSession();
  // Staff (master, SMM) see only tasks assigned to or created by them (D-42).
  const scopeCond = and(sql`(${t.business} is null or ${t.business} in ${biz})`, session ? scopeQuery(session, "task") : undefined);
  const cols = { t, name: schema.contacts.name, phone: schema.contacts.phone, email: schema.contacts.email };
  const [rows, [{ n: outboxCount }]] = await Promise.all([
    db().select(cols).from(t).leftJoin(schema.contacts, eq(schema.contacts.id, t.contactId))
      .where(and(eq(t.done, view === "done"), scopeCond, view === "outbox" ? sql`${t.draft} is not null` : undefined))
      .orderBy(view === "done" ? sql`${t.doneAt} desc nulls last` : sql`${t.dueAt} asc nulls last`).limit(300),
    db().select({ n: sql<number>`count(*)::int` }).from(t).where(and(eq(t.done, false), sql`${t.draft} is not null`, scopeCond)),
  ]);
  const now = new Date();
  const { to: endToday } = dayBounds(now);
  const open = view === "outbox" ? rows : rows.filter(() => true);
  const hl = sp.task && isUuid(sp.task) ? sp.task : null;
  const groups = view === "done" ? [{ title: "Выполнено", items: rows }] : [
    { title: "Просрочено", items: open.filter((r) => r.t.dueAt && r.t.dueAt < now) },
    { title: "Сегодня", items: open.filter((r) => r.t.dueAt && r.t.dueAt >= now && r.t.dueAt < endToday) },
    { title: "Позже", items: open.filter((r) => r.t.dueAt && r.t.dueAt >= endToday) },
    { title: "Без срока", items: open.filter((r) => !r.t.dueAt) },
  ].filter((g) => view !== "overdue" || g.title === "Просрочено");
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Задачи" sub="Задачи из сделок, заказов и автоматизаций, и ваши собственные" />
      <NewTask scope={scope} open={!!sp.new} />
      <Tabs active={view === "outbox" ? "?tab=outbox" : `?view=${view}`} items={[
        { href: "?view=open", label: "Все открытые" },
        { href: "?tab=outbox", label: "К отправке", count: outboxCount },
        { href: "?view=overdue", label: "Просроченные" },
        { href: "?view=done", label: "Выполненные" },
      ]} />
      {view === "outbox" ? (
        rows.length === 0 ? (
          <div className="card px-6 py-10 text-center text-sm text-muted">Нечего отправлять. Сюда попадают сообщения, которые система подготовила, но не смогла отправить сама: каналы пока не подключены.</div>
        ) : (
          <>
            <p className="mb-3 text-sm text-muted">Тексты готовы. Скопируйте или откройте WhatsApp, отправьте и нажмите «Отправлено».</p>
            <ul className="space-y-3">
              {rows.map(({ t: x, name, phone, email }) => (
                <OutboxCard key={x.id} it={{ id: x.id, title: x.title, draft: x.draft ?? "", channel: x.channel, contactId: x.contactId, name, phone, email,
                  dueLabel: x.dueAt ? `до ${dm(x.dueAt, true)}` : null, overdue: !!x.dueAt && x.dueAt < now, highlight: x.id === hl }} />
              ))}
            </ul>
          </>
        )
      ) : (
        <div className="space-y-6">
          {groups.every((g) => g.items.length === 0) && <div className="card px-6 py-10 text-center text-sm text-muted">{view === "done" ? "Выполненных задач пока нет." : "Задач нет. Добавьте первую кнопкой «Новая задача»."}</div>}
          {groups.filter((g) => g.items.length).map((g) => (
            <section key={g.title}>
              <h2 className={clsx("mb-2 text-sm font-semibold", g.title === "Просрочено" && "text-bad")}>{g.title} <span className="num font-normal text-muted">{g.items.length}</span></h2>
              <div className="card divide-y divide-line">
                {g.items.map(({ t: x, name }) => (
                  <div key={x.id} id={`task-${x.id}`} className={clsx("flex items-center", x.business && `rail ${BIZ[x.business].rail}`, x.id === hl && "bg-primary/5 ring-2 ring-inset ring-primary")}>
                    <div className="min-w-0 flex-1">
                      <TaskCheck id={x.id} done={x.done} title={x.title} overdue={!!x.dueAt && x.dueAt < now}
                        sub={[x.dueAt ? `до ${dm(x.dueAt, true)}` : null, name].filter(Boolean).join(", ")} />
                    </div>
                    {x.contactId && <Link href={`/crm/contacts/${x.contactId}`} className="hidden shrink-0 px-2 text-xs font-semibold text-primary sm:block">{name ?? "Клиент"}</Link>}
                    {!x.done && <Postpone id={x.id} dueAt={x.dueAt ? x.dueAt.toISOString() : null} />}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
