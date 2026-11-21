import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createQuote } from "@/lib/quote";
import { assertBiz, assertOrderId } from "@/lib/auth/biz-guard";

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = z.object({ orderId: z.string().uuid() }).parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  assertBiz(s, "homestory");
  await assertOrderId(s, b.orderId);
  const quote = await createQuote(b.orderId, { id: s.userId, name: s.name });
  return json({ quote }, 201);
});
