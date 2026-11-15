import { z } from "zod";
import { publicPost, formOptional } from "@/lib/links";
import { questionViaLink } from "@/lib/quote-public";
import { kickEngine } from "@/lib/engine/kick";

/** «Задать вопрос»: текст → комментарий в обсуждении заказа/сделки + уведомление ответственному. */
const post = publicPost({
  purpose: "quote", action: "question",
  rate: { max: 5, windowMs: 600_000 },
  schema: z.object({
    text: z.string().trim().min(3, "Напишите вопрос.").max(2000),
    name: formOptional(z.string().trim().max(120)),
    contact: formOptional(z.string().trim().max(120)),
  }),
  handle: async (tx, { link, data, actor }) => {
    await questionViaLink(tx, link!, data, actor);
    setTimeout(() => void kickEngine().catch(() => undefined), 300).unref?.();
  },
});

// Next checks the second argument of a route handler: it must be exactly `{ params }`.
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return post(req, ctx);
}
