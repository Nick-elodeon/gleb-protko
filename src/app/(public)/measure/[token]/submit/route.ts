import { publicPost } from "@/lib/links";
import { MeasureForm, submitMeasureRequest } from "@/lib/orders-public/measure";
import { kickEngine } from "@/lib/engine/kick";

/** Окна + адрес + комментарий → задача менеджеру «Согласовать замер», комментарий в заказе, событие `measure.request_submitted`. */
const post = publicPost({
  purpose: "measure", action: "submit",
  rate: { max: 6, windowMs: 600_000 },
  schema: MeasureForm,
  handle: async (tx, { link, data, actor }) => {
    await submitMeasureRequest(tx, link!, data, actor);
    setTimeout(() => void kickEngine().catch(() => undefined), 300).unref?.();
  },
});

// Next checks the second argument of a route handler: it must be exactly `{ params }`.
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return post(req, ctx);
}
