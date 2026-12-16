import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { markDistinct } from "@/lib/crm/merge";

const Body = z.object({ otherId: z.string().uuid() });
type Ctx = { params: Promise<{ id: string }> };

/** «Это разные люди»: пара запоминается и больше не предлагается. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Клиент");
  const b = await parseBody(req, Body);
  await markDistinct(s, id, b.otherId);
  return json({ ok: true });
});
