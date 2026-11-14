import Link from "next/link";
import clsx from "clsx";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz, BIZ } from "@/lib/scope";
import { dayBounds } from "@/lib/overview";
import { dm } from "@/lib/time";
import { PageHeader, Tabs } from "@/components/ui";
import { TaskCheck } from "@/components/crm/forms";
import { NewTask } from "@/components/tasks/new-task";

export const dynamic = "force-dynamic";

export default async function Tasks({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const sp = await searchParams;
  const view = sp.view ?? "open";
  const scope = await getScope();
  const biz = scopeBiz(scope);
  const rows = await db().select({ t: schema.tasks, name: schema.contacts.name }).from(schema.tasks)
    .leftJoin(schema.contacts, eq(schema.contacts.id, schema.tasks.contactId))
    .where(and(eq(schema.tasks.done, view === "done"), sql`(${schema.tasks.business} is null or ${schema.tasks.business} in ${biz})`))
    .orderBy(sql`${schema.tasks.dueAt} asc nulls last`).limit(300);
  const now = new Date();
  const { to: endToday } = dayBounds(now);
  const groups = view === "done" ? [{ title: "Выполнено", items: rows }] : [
    { title: "Просрочено", items: rows.filter((r) => r.t.dueAt && r.t.dueAt < now) },
    { title: "Сегодня", items: rows.filter((r) => r.t.dueAt && r.t.dueAt >= now && r.t.dueAt < endToday) },
    { title: "Позже", items: rows.filter((r) => r.t.dueAt && r.t.dueAt >= endToday) },
    { title: "Без срока", items: rows.filter((r) => !r.t.dueAt) },
  ].filter((g) => view !== "overdue" || g.title === "Просрочено");
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Задачи" sub="Задачи из сделок, заказов и автоматизаций, и ваши собственные" />
      <NewTask scope={scope} />
      <Tabs active={`?view=${view}`} items={[{ href: "?view=open", label: "Все открытые" }, { href: "?view=overdue", label: "Просроченные" }, { href: "?view=done", label: "Выполненные" }]} />
      <div className="space-y-6">
        {groups.every((g) => g.items.length === 0) && <div className="card px-6 py-10 text-center text-sm text-muted">Задач нет.</div>}
        {groups.filter((g) => g.items.length).map((g) => (
          <section key={g.title}>
            <h2 className={clsx("mb-2 text-sm font-semibold", g.title === "Просрочено" && "text-bad")}>{g.title} <span className="num font-normal text-muted">{g.items.length}</span></h2>
            <div className="card divide-y divide-line">
              {g.items.map(({ t, name }) => (
                <div key={t.id} className={clsx(t.business && `rail ${BIZ[t.business].rail}`)}>
                  <TaskCheck id={t.id} done={t.done} title={t.title} overdue={!!t.dueAt && t.dueAt < now}
                    sub={[t.dueAt ? `до ${dm(t.dueAt, true)}` : null, name].filter(Boolean).join(", ")} />
                  {t.contactId && <Link href={`/crm/contacts/${t.contactId}`} className="sr-only">Открыть клиента {name}</Link>}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
