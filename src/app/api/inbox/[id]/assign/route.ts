import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertConversationId } from "@/lib/auth/biz-guard";
import { can } from "@/lib/auth/can";
import { assignConversation } from "@/lib/crm/leads";

const Body = z.object({ userId: z.string().uuid() });
type Ctx = { params: Promise<{ id: string }> };

/** «Передать другому»: диалог и его открытая заявка — выбранному человеку бизнеса; ему уведомление. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Диалог");
  await assertConversationId(s, id);
  if (!can(s, "nav.inbox")) throw new HttpError(403, "Входящие вам недоступны.");
  const b = await parseBody(req, Body);
  await assignConversation(id, b.userId, { userId: s.userId, name: s.name });
  return json({ ok: true });
});
