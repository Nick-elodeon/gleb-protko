import { notFound } from "next/navigation";
import { requireSession } from "@/lib/auth";
import { taskCard, teamUsers, resolveTaskId } from "@/app/api/tasks/_lib";
import { TaskPage } from "@/components/tasks/task-page";

export const dynamic = "force-dynamic";

/** /tasks/214 (or a uuid): the card as a page; properties in the right column ≥1100 px. */
export default async function TaskById({ params }: { params: Promise<{ id: string }> }) {
  const s = await requireSession("viewer");
  let card;
  try { card = await taskCard(s, await resolveTaskId((await params).id)); } catch { notFound(); }
  const people = (await teamUsers()).map((p) => ({ id: p.id, name: p.name, job: p.job, role: p.role }));
  return <TaskPage initial={JSON.parse(JSON.stringify(card))} people={people} isManager={s.role === "owner" || s.role === "manager"} />;
}
