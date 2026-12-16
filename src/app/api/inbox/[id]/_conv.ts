import { eq } from "drizzle-orm";
import { requireSession, HttpError, type Session } from "@/lib/auth";
import { uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { NotFound } from "@/lib/crm/errors";
import { assertBiz } from "@/lib/auth/biz-guard";
import { can } from "@/lib/auth/can";

/** A person who may answer in «Входящие», and the dialog of their business (another business — 403). */
export async function inboxConversation(rawId: string): Promise<{ s: Session; id: string; business: "polar" | "homestory"; channel: string }> {
  const s = await requireSession("editor");
  const id = uuidParam(rawId, "Диалог");
  if (!can(s, "nav.inbox")) throw new HttpError(403, "Входящие вам недоступны.");
  const [conv] = await db().select({ business: schema.conversations.business, channel: schema.conversations.channel }).from(schema.conversations).where(eq(schema.conversations.id, id));
  if (!conv) throw new NotFound("Диалог не найден: возможно, его уже удалили.");
  assertBiz(s, conv.business);
  return { s, id, business: conv.business, channel: conv.channel };
}
