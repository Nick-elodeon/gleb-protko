import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { setItemStatus } from "@/lib/marketing/insights/store";

const Body = z.object({ status: z.enum(["new", "testing", "confirmed", "rejected"]), note: z.string().max(500).default("") });

/** M7: the owner's decision on an idea / hypothesis: взять в работу (testing), подтвердить, отклонить, вернуть в новые. */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  const { id } = await ctx.params;
  const b = Body.parse(await req.json());
  const it = await setItemStatus(s, z.string().uuid().parse(id), b.status, b.note);
  return json({ ok: true, id: it.id, status: it.status, labItemId: it.labItemId });
});
