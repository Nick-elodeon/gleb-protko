import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { moveDeal } from "@/lib/crm/service";
import { PIPELINES } from "@/lib/crm/constants";

const Body = z.object({
  stage: z.string().optional(), status: z.enum(["open", "won", "lost"]).optional(), lostReason: z.string().max(300).optional(),
  title: z.string().min(1).max(200).optional(), value: z.number().min(0).max(1_000_000).optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const b = Body.parse(await req.json());
  if (b.title !== undefined || b.value !== undefined) {
    await db().update(schema.deals).set({ ...(b.title ? { title: b.title } : {}), ...(b.value !== undefined ? { value: String(b.value) } : {}) }).where(eq(schema.deals.id, id));
  }
  if (b.stage) {
    const [cur] = await db().select().from(schema.deals).where(eq(schema.deals.id, id));
    if (!cur) throw new HttpError(404, "Сделка не найдена");
    const [pk, sk] = b.stage.split(":");
    if (!PIPELINES.some((p) => p.key === pk && p.business === cur.business && p.stages.some((x) => x.key === sk))) throw new HttpError(400, "Неизвестный этап");
  }
  if (b.stage || b.status) {
    try { return json({ deal: await moveDeal(id, b, s.name) }); }
    catch (e) { throw new HttpError(400, (e as Error).message); }
  }
  return json({ ok: true });
});
