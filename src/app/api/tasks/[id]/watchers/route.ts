import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { subscribe } from "@/lib/activity/subscriptions";
import { withTx, mutate, userActor } from "@/lib/mutate";
import { route, json, parseBody } from "@/lib/http";
import { schema } from "@/lib/db";
import { resolveTaskId, loadForWrite } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };

/** POST /api/tasks/:id/watchers {userIds} — set the watcher list (subscriptions with reason «manual»). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  const id = await resolveTaskId((await params).id);
  const { userIds } = await parseBody(req, z.object({ userIds: z.array(z.string().uuid()).max(30) }));
  await loadForWrite(s, id);
  const sub = schema.subscriptions;
  await withTx(async (tx) => {
    const cur = (await tx.select({ userId: sub.userId }).from(sub).where(and(eq(sub.entityType, "task"), eq(sub.entityId, id), eq(sub.muted, false)))).map((r) => r.userId);
    const add = userIds.filter((u) => !cur.includes(u)), del = cur.filter((u) => !userIds.includes(u));
    for (const u of add) {
      await subscribe(tx, u, { type: "task", id }, "manual");
      await tx.update(sub).set({ muted: false }).where(and(eq(sub.entityType, "task"), eq(sub.entityId, id), eq(sub.userId, u)));
    }
    for (const u of del) await tx.update(sub).set({ muted: true }).where(and(eq(sub.entityType, "task"), eq(sub.entityId, id), eq(sub.userId, u)));
    if (add.length || del.length) await mutate(tx, { entityType: "task", entityId: id, actor: userActor(s.userId), changes: { watchers: [cur, userIds] } });
  });
  return json({ ok: true, watchers: userIds });
});
