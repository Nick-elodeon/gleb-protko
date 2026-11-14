import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";

const Body = z.object({ status: z.enum(["open", "pending", "closed"]).optional(), assignToMe: z.boolean().optional(), assigneeId: z.string().uuid().nullable().optional() });
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const b = Body.parse(await req.json());
  const [c] = await db().update(schema.conversations).set({
    ...(b.status ? { status: b.status, ...(b.status === "closed" ? { slaDueAt: null, unread: 0 } : {}) } : {}),
    ...(b.assignToMe ? { assigneeId: s.userId } : b.assigneeId !== undefined ? { assigneeId: b.assigneeId } : {}),
  }).where(eq(schema.conversations.id, id)).returning();
  return json({ conversation: c });
});
