import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createTask } from "@/lib/crm/service";

const Body = z.object({
  title: z.string().min(1).max(300), business: z.enum(["polar", "homestory"]).nullish(), dueAt: z.string().datetime({ offset: true }).nullish(),
  contactId: z.string().uuid().nullish(), dealId: z.string().uuid().nullish(), orderId: z.string().uuid().nullish(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json());
  const task = await createTask({ ...b, dueAt: b.dueAt ? new Date(b.dueAt) : null, assigneeId: s.userId, business: b.business ?? null });
  return json({ task });
});
