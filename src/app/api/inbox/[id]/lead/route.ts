import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertConversationId } from "@/lib/auth/biz-guard";
import { resolveLead } from "@/lib/crm/leads";
import { LeadBody, runLeadDecision } from "@/lib/crm/lead-api";

type Ctx = { params: Promise<{ id: string }> };

/** «Принять» / «Изменить» / «Не заявка» на заявке диалога: одно нажатие. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Диалог");
  await assertConversationId(s, id);
  const b = await parseBody(req, LeadBody);
  const lead = await resolveLead({ conversationId: id });
  return json(await runLeadDecision(s, lead.dealId, b));
});
