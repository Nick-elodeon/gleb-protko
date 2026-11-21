import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { setUnsubscribed } from "@/lib/consent/unsubscribe";
import { assertContactBiz } from "@/lib/auth/biz-guard";

const Body = z.object({ contactId: z.string().uuid(), on: z.boolean() });

/** S14: сотрудник снимает (или ставит) отметку «клиент попросил не писать». Рассылочные согласия это не возвращает: их клиент даёт сам. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = await parseBody(req, Body);
  await assertContactBiz(s, b.contactId);
  await setUnsubscribed(b.contactId, b.on, s.userId);
  return json({ ok: true, unsubscribed: b.on });
});
