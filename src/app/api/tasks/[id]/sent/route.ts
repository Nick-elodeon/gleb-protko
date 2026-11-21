import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { markTaskSent } from "@/lib/crm/manual";
import { loadForWrite } from "../../_lib";

type Ctx = { params: Promise<{ id: string }> };

/** «Отправлено»: the text of a «К отправке» task was sent by hand. Records the message, clears «ждёт ответа», closes the task. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Задача");
  await loadForWrite(s, id);
  const raw = await req.text();
  const b = raw.trim() ? await parseBody(new Request(req.url, { method: "POST", body: raw }), z.object({ text: z.string().max(4000).optional() })) : {};
  const r = await markTaskSent(id, { text: b.text, actor: s.name, authorId: s.userId });
  return json({ task: r.task, messageId: r.message?.id ?? null, duplicate: r.duplicate });
});
