import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { assertBiz } from "@/lib/auth/biz-guard";
import { can } from "@/lib/auth/can";
import { HttpError } from "@/lib/auth";
import { NotFound } from "@/lib/crm/errors";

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
  const set = {
    ...(b.status ? { status: b.status, ...(b.status === "closed" ? { slaDueAt: null, unread: 0 } : {}) } : {}),
    ...(b.assignToMe ? { assigneeId: s.userId } : b.assigneeId !== undefined ? { assigneeId: b.assigneeId } : {}),
  };
  if (!Object.keys(set).length) return json({ ok: true });
  const [c] = await db().update(schema.conversations).set(set).where(eq(schema.conversations.id, id)).returning();
  if (!c) throw new NotFound("Диалог не найден: возможно, его уже удалили.");
  return json({ conversation: c });
});
