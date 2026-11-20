import { redirect } from "next/navigation";
import { Suspense } from "react";
import { sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { requireSession } from "@/lib/auth";
import { listTasks, TASK_VIEWS, type TaskView } from "@/lib/crm/tasks";
import { TASK_STATUSES, type Business, type TaskStatus } from "@/lib/db/schema";
import { PageHeader } from "@/components/ui";
import { TaskList } from "@/components/tasks/task-list";
import { CameraSlot } from "@/components/activity";
import { teamUsers, taskScope } from "@/app/api/tasks/_lib";
import type { TaskRowV } from "@/components/tasks/types";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

type SP = Record<string, string | undefined>;

/** «Задачи» (SPEC §3.4): views, list/board/people, quick add, bulk; the card opens in a Sheet (`?open=N`). */
export default async function Tasks({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const s = await requireSession("viewer");
  // «К отправке» переехало в «Решения → Отправить вручную».
  if (sp.tab === "outbox" || sp.view === "outbox") redirect(`/decisions?kind=outbox${sp.task ? `&task=${sp.task}` : ""}`);
  // Legacy links: ?view=done; a staff member lands on «Мои сегодня».
  const view: TaskView = (TASK_VIEWS as readonly string[]).includes(sp.view ?? "") ? (sp.view as TaskView) : s.role === "staff" ? "mine" : "open";
  const mode = sp.mode === "board" || sp.mode === "people" ? sp.mode : "list";
  const scope = await getScope();
  const biz = scopeBiz(scope);
  const where = taskScope(s, biz);
  const status = (sp.status ?? "").split(",").filter((x) => (TASK_STATUSES as readonly string[]).includes(x)) as TaskStatus[];
  const due = ["overdue", "today", "tomorrow", "week", "none"].includes(sp.due ?? "") ? (sp.due as "overdue") : undefined;
  const [list, people, labelRows] = await Promise.all([
    listTasks(s, {
      view: mode === "board" && view !== "done" && !status.length ? "open" : view, status, assignee: sp.assignee, business: sp.business === "polar" || sp.business === "homestory" ? (sp.business as Business) : undefined,
      due, label: sp.label, q: sp.q, sort: sp.sort === "priority" || sp.sort === "created" ? sp.sort : undefined,
    }, where),
    teamUsers(),
    db().execute(sql`select distinct unnest(labels) as l from tasks where archived_at is null order by 1 limit 50`) as unknown as Promise<{ l: string }[]>,
  ]);
  // Board shows closed tasks too (the «Готово» column) — only those closed in the last 7 days.
  let rows = list.rows;
  if (mode === "board" && view !== "done" && !status.length) {
    const recent = await listTasks(s, { view: "done", limit: 100, business: sp.business === "polar" || sp.business === "homestory" ? (sp.business as Business) : undefined }, where);
    rows = [...rows, ...recent.rows.filter((r) => r.doneAt && r.doneAt.getTime() > Date.now() - 7 * 86400_000)];
  }
  const ser: TaskRowV[] = rows.map((r) => ({
    id: r.id, number: r.number, title: r.title, status: r.status, priority: r.priority, business: r.business, dueAt: r.dueAt?.toISOString() ?? null,
    assigneeId: r.assigneeId, assigneeName: r.assigneeName, createdBy: r.createdBy, kind: r.kind, labels: r.labels, comments: r.comments, files: r.files,
    checkDone: r.checkDone, checkTotal: r.checkTotal, subtasks: r.subtasks, parentId: r.parentId, needsReview: r.needsReview, reviewState: r.reviewState,
    refKey: r.refKey, contactName: r.contactName, orderNumber: r.orderNumber,
  }));
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={t("common.common.zadachi")} sub={t("tasks.tasks.moiPostavlennyeMnoyI")}
        actions={s.role !== "staff" ? <a href="/settings/templates" className="btn-ghost min-h-[40px] text-sm">{t("tasks.tasks.shablonyZadach")}</a> : undefined} />
      <TaskList rows={ser} total={list.total} people={people.map((p) => ({ id: p.id, name: p.name, job: p.job, role: p.role }))} meId={s.userId}
        view={view} mode={mode} isManager={s.role === "owner" || s.role === "manager"} showBizRail={scope === "all"}
        labels={labelRows.map((x) => x.l)} />
      <Suspense fallback={null}><CameraSlot /></Suspense>
    </div>
  );
}
