import { and, asc, notInArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { publicUser } from "@/lib/crm/team";
import { PageHeader } from "@/components/ui";
import { People } from "./_components/people";
import { ExecutorPicker } from "./_components/executor-picker";
import { executorCandidates, resolveExecutor } from "@/lib/crm/executor";

export const dynamic = "force-dynamic";

/** Люди (SPEC §3.19, 1C.5): «Добавить человека» за 3 поля, приглашение ссылкой, деактивация с передачей задач (D-54). */
export default async function Team() {
  const s = await getSession();
  const head = <PageHeader title="Люди" back={{ href: "/settings", label: "Настройки" }} sub="Кто работает в панели, на какой должности и в каком бизнесе." />;
  if (!s || !can(s, "user.manage")) return <div className="page-form">{head}<div className="card px-5 py-8 text-center text-sm text-muted">Управлять командой может только владелец.</div></div>;
  const t = schema.tasks;
  const [users, open, execs, executor] = await Promise.all([
    db().select().from(schema.users).orderBy(asc(schema.users.createdAt)),
    db().select({ id: t.assigneeId, n: sql<number>`count(*)::int` }).from(t).where(and(notInArray(t.status, ["done", "cancelled"]), sql`${t.assigneeId} is not null`)).groupBy(t.assigneeId),
    executorCandidates(), resolveExecutor(),
  ]);
  const openBy = new Map(open.map((r) => [r.id, r.n]));
  const people = users.map((u) => ({ ...publicUser(u), openTasks: openBy.get(u.id) ?? 0 }));
  return (
    <div className="page-form">
      {head}
      <ExecutorPicker options={execs} current={executor?.id ?? null} />
      <People people={people} meId={s.userId} />
    </div>
  );
}
