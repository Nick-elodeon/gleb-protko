import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { undoMerge } from "@/lib/crm/merge";

const Body = z.object({ mergeId: z.string().uuid() });
type Ctx = { params: Promise<{ id: string }> };

/** «Расклеить» в течение 30 дней: карточка возвращается со своим id, всё, что переехало, едет обратно. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Клиент");
  const b = await parseBody(req, Body);
  const r = await undoMerge(s, id, b.mergeId);
  return json({ ok: true, restoredId: r.restoredId });
});
