import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { TASK_STATUSES } from "@/lib/db/schema";
import { setTaskStatus, updateTask, type TaskPatch } from "@/lib/crm/tasks";
import { withTx, userActor } from "@/lib/mutate";
import { route, json, parseBody } from "@/lib/http";
import { writableIds } from "../_lib";

const Snapshot = z.object({
  id: z.string().uuid(), assigneeId: z.string().uuid().nullable(), dueAt: z.string().nullable(), status: z.enum(TASK_STATUSES),
  labels: z.array(z.string()), archivedAt: z.string().nullable(),
});
const Body = z.union([
  z.object({
    ids: z.array(z.string().uuid()).min(1).max(200),
    op: z.object({
      assigneeId: z.string().uuid().nullable().optional(), dueAt: z.string().datetime({ offset: true }).nullable().optional(),
      status: z.enum(TASK_STATUSES).optional(), addLabel: z.string().trim().min(1).max(40).optional(), removeLabel: z.string().max(40).optional(),
      archive: z.boolean().optional(),
    }),
  }),
  /** «Отменить» (8 s): put back the snapshot returned by the action. */
  z.object({ restore: z.array(Snapshot).min(1).max(200) }),
]);

/**
 * POST /api/tasks/bulk {ids, op} → {done, failed[], before[]} — one audit row per task; a task that cannot change
 * (no rights, required checklist item) is reported, the others still change. `{restore: before}` undoes it.
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  const b = await parseBody(req, Body);
  const actor = userActor(s.userId);
  if ("restore" in b) {
    const allowed = new Set((await writableIds(s, b.restore.map((x) => x.id))).map((t) => t.id));
    let done = 0;
    const failed: { id: string; error: string }[] = [];
    await withTx(async (tx) => {
      for (const snap of b.restore) {
        if (!allowed.has(snap.id)) continue;
        try {
          await tx.transaction(async (sp) => {
            await updateTask(sp as never, snap.id, {
              assigneeId: snap.assigneeId, dueAt: snap.dueAt ? new Date(snap.dueAt) : null, labels: snap.labels,
              archivedAt: snap.archivedAt ? new Date(snap.archivedAt) : null,
            }, actor, { auditAction: "undo" });
            // The snapshot comes from the client: closing as «done» goes through the same checks as a normal close
            // (required checklist items, open subtasks, review) — no `force` here.
            await setTaskStatus(sp as never, snap.id, snap.status, actor);
          });
          done++;
        } catch (e) {
          failed.push({ id: snap.id, error: e instanceof Error ? e.message : "Не удалось вернуть" });
        }
      }
    });
    return json({ done, failed });
  }
  const rows = await writableIds(s, b.ids);
  const allowed = new Set(rows.map((r) => r.id));
  const failed: { id: string; error: string }[] = b.ids.filter((id) => !allowed.has(id)).map((id) => ({ id, error: "Нет прав или задача удалена" }));
  const before = rows.map((t) => ({ id: t.id, assigneeId: t.assigneeId, dueAt: t.dueAt?.toISOString() ?? null, status: t.status, labels: t.labels, archivedAt: t.archivedAt?.toISOString() ?? null }));
  const ok: string[] = [];
  await withTx(async (tx) => {
    for (const t of rows) {
      try {
        await tx.transaction(async (sp) => {
          const patch: TaskPatch = {};
          if (b.op.assigneeId !== undefined) patch.assigneeId = b.op.assigneeId;
          if (b.op.dueAt !== undefined) patch.dueAt = b.op.dueAt ? new Date(b.op.dueAt) : null;
          if (b.op.addLabel) patch.labels = [...new Set([...t.labels, b.op.addLabel])];
          if (b.op.removeLabel) patch.labels = t.labels.filter((l) => l !== b.op.removeLabel);
          if (b.op.archive !== undefined) patch.archivedAt = b.op.archive ? new Date() : null;
          if (Object.keys(patch).length) await updateTask(sp as never, t.id, patch, actor);
          if (b.op.status) await setTaskStatus(sp as never, t.id, b.op.status, actor);
        });
        ok.push(t.id);
      } catch (e) {
        failed.push({ id: t.id, error: e instanceof Error ? e.message : "Не удалось изменить" });
      }
    }
  });
  return json({ done: ok.length, failed, before: before.filter((x) => ok.includes(x.id)) });
});
