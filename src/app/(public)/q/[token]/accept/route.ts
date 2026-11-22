import { z } from "zod";
import { publicPost, formBool } from "@/lib/links";
import { acceptViaLink } from "@/lib/quote-public";
import { kickEngine } from "@/lib/engine/kick";

/** «Принять»: имя + согласие, одним шагом. Принятие, аудит и событие `quote.accepted` — в одной транзакции (publicPost). */
const post = publicPost({
  purpose: "quote", action: "accept",
  rate: { max: 6, windowMs: 600_000 },
  schema: z.object({
    name: z.string().trim().min(2, "Укажите имя и фамилию.").max(120),
    agree: formBool.refine((v) => v === true, "Отметьте согласие с предложением."),
  }),
  handle: async (tx, { link, data, actor }) => {
    const r = await acceptViaLink(tx, link!, data.name, actor);
    // Сделка следует за заказом (КП принято): после коммита, без влияния на ответ клиенту.
    if (!r.already) setTimeout(() => void import("@/lib/orders/deal-sync").then((m) => m.syncDealByQuote(r.quoteId)).catch(() => undefined), 200).unref?.();
    // Воркер подберёт событие за 2 с; в режиме ENGINE_INLINE (ноутбук, тесты) разбираем очередь после коммита.
    setTimeout(() => void kickEngine().catch(() => undefined), 300).unref?.();
  },
});

// Next checks the second argument of a route handler: it must be exactly `{ params }`.
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return post(req, ctx);
}
