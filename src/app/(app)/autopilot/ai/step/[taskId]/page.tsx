import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { aiStepOf, aiReady } from "@/lib/ai";
import { HumanStep } from "@/components/ai";
import { t as tl } from "@/i18n";
import { initLocale } from "@/i18n/server";

export const dynamic = "force-dynamic";

/** One manual AI step (`tasks.kind='ai_step'`) — until the task card renders `HumanStep` itself (request to 1A). */
export default async function AiStepPage({ params }: { params: Promise<{ taskId: string }> }) {
  await initLocale(); // язык пользователя для t(): при переходе между страницами раскладка не перерисовывается
  const { taskId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(taskId)) notFound();
  const session = await getSession();
  const [row] = await db().select({ t: schema.tasks, assignee: schema.users.name }).from(schema.tasks)
    .leftJoin(schema.users, eq(schema.users.id, schema.tasks.assigneeId)).where(eq(schema.tasks.id, taskId));
  const step = row ? aiStepOf(row.t) : null;
  if (!row || !step) notFound();
  const t = row.t;
  const mayAct = !!session && (t.assigneeId === session.userId || can(session, "entity.write", { type: "task", business: t.business, ownerIds: { assigneeId: t.assigneeId, createdBy: t.createdBy } }));
  const ready = await aiReady();
  return (
    <div className="page-form space-y-4">
      <nav aria-label={tl("common.common.nazad")}><Link href="/decisions" className="text-[14px] text-ink-2 underline">{tl("autopilot.taskId.resheniya")}</Link></nav>
      <h1 className="h1">{step.title}</h1>
      <HumanStep
        taskId={t.id}
        step={{ title: step.title, form: step.form, prefill: step.prefill, hint: step.hint, reason: step.reason, reasonText: step.reasonText, step: step.step, aiDraft: step.aiDraft }}
        assigneeName={row.assignee}
        dueAt={t.dueAt ? t.dueAt.toISOString() : null}
        done={t.done || !mayAct}
        aiAvailable={ready}
      />
      {!mayAct && !t.done && <p className="text-[14px] text-muted">{tl("autopilot.taskId.etotShagNaznachenDrugomu")}</p>}
    </div>
  );
}
