import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { dismissUnrouted, routeUnrouted } from "@/lib/crm/unrouted";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("route"), business: z.enum(["polar", "homestory"]) }),
  z.object({ action: z.literal("dismiss") }),
]);
type Ctx = { params: Promise<{ id: string }> };

/** «Не распределено»: только владелец решает, в какой бизнес сообщение (или убирает спам). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("owner");
  const id = uuidParam((await params).id, "Сообщение");
  const b = await parseBody(req, Body);
  if (b.action === "dismiss") { await dismissUnrouted(id); return json({ ok: true }); }
  return json(await routeUnrouted(id, b.business, { userId: s.userId }));
});
