import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { markMessageSentManually, retryMessage } from "@/lib/crm/service";
import { assertMessageId } from "@/lib/auth/biz-guard";

type Ctx = { params: Promise<{ id: string; mid: string }> };

/** Actions on a message that was not delivered: `retry` (send again) or `manual` (I sent it myself). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { mid } = await params;
  const id = uuidParam(mid, "Сообщение");
  await assertMessageId(s, id);
  const { action } = await parseBody(req, z.object({ action: z.enum(["retry", "manual"]) }));
  const r = action === "retry" ? await retryMessage(id, s.name) : await markMessageSentManually(id, s.name);
  return json({ message: r.message });
});
