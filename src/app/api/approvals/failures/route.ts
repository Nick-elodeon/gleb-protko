import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { userActor, withTx, mutate } from "@/lib/mutate";
import { retryApproval } from "@/lib/approvals";

const Body = z.object({ id: z.string().min(3).max(80), action: z.enum(["retry", "ack"]) });

/** «Сбои автоматики» (owner): retry a failed approval execution / a failed event, or mark it as seen. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("owner");
  const b = await parseBody(req, Body);
  const [source, ref] = b.id.split(/:(.+)/);
  if (source === "approval") {
    const r = await retryApproval(ref);
    return json({ ok: r === "done", message: r === "done" ? "Выполнено" : "Снова не получилось: смотрите причину" });
  }
  if (source === "event") {
    const id = Number(ref);
    if (!Number.isInteger(id)) return json({ error: "Неверный идентификатор" }, 400);
    if (b.action === "retry") {
      await db().update(schema.domainEvents).set({ failedAt: null, error: null, attempts: 0 }).where(eq(schema.domainEvents.id, id));
      return json({ ok: true, message: "Событие поставлено в очередь снова" });
    }
    await withTx((tx) => mutate(tx, { entityType: "domain_event", entityId: String(id), changes: { seen: [null, true] }, actor: userActor(s.userId) }));
    return json({ ok: true, message: "Отмечено" });
  }
  return json({ error: "Этот сбой разбирается в Автопилоте" }, 400);
});
