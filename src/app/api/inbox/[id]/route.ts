import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { assertBiz } from "@/lib/auth/biz-guard";
import { can } from "@/lib/auth/can";
import { HttpError } from "@/lib/auth";
import { NotFound } from "@/lib/crm/errors";
import { assignConversation } from "@/lib/crm/leads";

const Body = z.object({ status: z.enum(["open", "pending", "closed"]).optional(), assignToMe: z.boolean().optional(), assigneeId: z.string().uuid().nullable().optional() });
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Диалог");
  const b = await parseBody(req, Body);
  if (!can(s, "nav.inbox")) throw new HttpError(403, "Входящие вам недоступны.");
  const [cur] = await db().select({ business: schema.conversations.business }).from(schema.conversations).where(eq(schema.conversations.id, id));
  if (!cur) throw new NotFound("Диалог не найден: возможно, его уже удалили.");
  assertBiz(s, cur.business);
  // «Передать другому» и «Взять себе» — через распределение: проверка человека, заявка диалога, уведомление новому ответственному.
  if (b.assigneeId || b.assignToMe) await assignConversation(id, b.assigneeId ?? s.userId, { userId: s.userId, name: s.name });
  const set = {
    ...(b.status ? { status: b.status, ...(b.status === "closed" ? { slaDueAt: null, unread: 0 } : {}) } : {}),
    ...(b.assigneeId === null && !b.assignToMe ? { assigneeId: null } : {}),
  };
  if (!Object.keys(set).length) {
    const [c] = await db().select().from(schema.conversations).where(eq(schema.conversations.id, id));
    return json({ conversation: c ?? null, ok: true });
  }
  const [c] = await db().update(schema.conversations).set(set).where(eq(schema.conversations.id, id)).returning();
  if (!c) throw new NotFound("Диалог не найден: возможно, его уже удалили.");
  return json({ conversation: c });
});
