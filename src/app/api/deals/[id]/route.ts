import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { moveDeal, updateDeal } from "@/lib/crm/service";
import { NotFound } from "@/lib/crm/errors";
import { assertBiz } from "@/lib/auth/biz-guard";
import { PIPELINES } from "@/lib/crm/constants";

const Body = z.object({
  stage: z.string().max(80).optional(), status: z.enum(["open", "won", "lost"]).optional(), lostReason: z.string().max(300).optional(),
  title: z.string().trim().min(1).max(200).optional(), value: z.number().min(0).max(1_000_000).optional(),
  expectedAt: z.string().datetime({ offset: true }).nullable().optional(), ownerId: z.string().uuid().nullable().optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Сделка");
  const b = await parseBody(req, Body);
  const [cur] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  if (!cur) throw new NotFound("Сделка не найдена: возможно, её уже удалили.");
  assertBiz(s, cur.business);
  if (s.role === "staff" && cur.ownerId !== s.userId) throw new HttpError(403, "Эта сделка не ваша.");
  if (b.stage) {
    const [pk, sk] = b.stage.split(":");
    if (!PIPELINES.some((p) => p.key === pk && p.business === cur.business && p.stages.some((x) => x.key === sk))) throw new HttpError(400, "Этап не относится к воронке этой сделки.");
  }
  if (b.title !== undefined || b.value !== undefined || b.expectedAt !== undefined || b.ownerId !== undefined) {
    await updateDeal(id, { title: b.title, value: b.value, ownerId: b.ownerId, expectedAt: b.expectedAt === undefined ? undefined : b.expectedAt ? new Date(b.expectedAt) : null }, s.name);
  }
  if (b.stage || b.status) return json({ deal: await moveDeal(id, b, s.name) });
  const [deal] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
  return json({ deal });
});
