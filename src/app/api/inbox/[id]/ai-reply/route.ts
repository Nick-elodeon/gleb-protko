import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { AI_REPLY_REASONS } from "@/lib/db/schema";
import { firstReplyFor, rejectDraft, sendDraft } from "@/lib/messaging/first-reply";
import { userActor } from "@/lib/mutate";
import { inboxConversation } from "../_conv";

const Body = z.discriminatedUnion("action", [
  /** «Отправить» (как есть) / «Изменить и отправить» (`text`); `manual` — канал не подключён: человек отправил сам. */
  z.object({ action: z.literal("send"), draftId: z.string().uuid(), text: z.string().trim().min(1).max(4000).optional(), manual: z.boolean().optional() }),
  /** «Не отправлять» + причина-чип и, если хочется, пара слов. */
  z.object({ action: z.literal("reject"), draftId: z.string().uuid(), reason: z.enum(AI_REPLY_REASONS).optional(), text: z.string().trim().max(300).optional() }),
  /** «Написать заново» — новый черновик по всей переписке. */
  z.object({ action: z.literal("regenerate") }),
]);
type Ctx = { params: Promise<{ id: string }> };

/** «ИИ предлагает ответ» в диалоге: отправить, изменить и отправить, не отправлять, написать заново. Ничего не уходит без нажатия. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { s, id } = await inboxConversation((await params).id);
  const b = await parseBody(req, Body);
  if (b.action === "regenerate") return json({ result: await firstReplyFor(id, { actor: userActor(s.userId), force: true }) });
  const [d] = await db().select({ id: schema.aiReplyDrafts.id }).from(schema.aiReplyDrafts).where(and(eq(schema.aiReplyDrafts.id, b.draftId), eq(schema.aiReplyDrafts.conversationId, id)));
  if (!d) throw new NotFound("Черновик не найден");
  const who = { userId: s.userId, name: s.name, owner: s.role === "owner" };
  if (b.action === "send") {
    const r = await sendDraft(d.id, { text: b.text, who, manual: b.manual, via: "thread" });
    return json({ ok: true, delivery: r.delivery, verdict: r.verdict });
  }
  await rejectDraft(d.id, { reason: b.reason ?? null, reasonText: b.text ?? null, who, via: "thread" });
  return json({ ok: true });
});
