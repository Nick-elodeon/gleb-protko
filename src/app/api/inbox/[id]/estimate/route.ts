import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { assertConversationId } from "@/lib/auth/biz-guard";
import { estimatesSession } from "@/lib/estimates/service";
import { estimateFromConversation } from "@/lib/crm/estimate-from-chat";

type Ctx = { params: Promise<{ id: string }> };

/** «Сделать смету из переписки»: черновик сметы HomeStory из сообщений и фото клиента; открывается в редакторе. */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const s0 = await requireSession("editor");
  const id = uuidParam((await params).id, "Диалог");
  await assertConversationId(s0, id);
  const s = await estimatesSession(true);
  const r = await estimateFromConversation(id, s);
  return json({ ...r, href: `/orders/estimates/${r.estimateId}` }, 201);
});
