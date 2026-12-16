import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { HttpError } from "@/lib/auth";
import { NotFound } from "@/lib/crm/errors";
import { assertBiz } from "@/lib/auth/biz-guard";
import { can } from "@/lib/auth/can";
import { sendMessage } from "@/lib/crm/service";
import { settleDraftAfterSend } from "@/lib/messaging/draft";
import { settleOnHumanReply } from "@/lib/messaging/first-reply";

const Body = z.object({ text: z.string().min(1, "Напишите текст сообщения").max(4000), note: z.boolean().default(false), manual: z.boolean().default(false), draftRunId: z.string().uuid().optional() });
type Ctx = { params: Promise<{ id: string }> };

/** Send a reply, save a note, or (`manual: true`) record that the text was sent by hand. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Диалог");
  const b = await parseBody(req, Body);
  if (!can(s, "nav.inbox")) throw new HttpError(403, "Входящие вам недоступны.");
  const [conv] = await db().select({ business: schema.conversations.business }).from(schema.conversations).where(eq(schema.conversations.id, id));
  if (!conv) throw new NotFound("Диалог не найден: возможно, его уже удалили.");
  assertBiz(s, conv.business);
  const r = await sendMessage(id, b.text, { authorId: s.userId, note: b.note, manual: b.manual, actor: s.name });
  if (b.draftRunId && !b.note && r.message.delivery !== "failed") await settleDraftAfterSend(id, b.draftRunId, b.text);
  // ответ человека из поля ввода, пока ждал черновик ИИ «ИИ предлагает ответ», — тоже вердикт по черновику (свой ответ вместо него)
  if (!b.note && r.message.delivery !== "failed") await settleOnHumanReply(id, b.text, { userId: s.userId, name: s.name }).catch((e) => console.error("[first-reply] settle", (e as Error).message));
  return json({ message: r.message });
});
