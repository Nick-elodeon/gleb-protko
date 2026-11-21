import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { PAYMENT_KINDS, PAYMENT_METHODS, PaymentError, recordPayment } from "@/lib/crm/payments";
import { moneyCents, rigaDate } from "@/lib/homestory-schemas";
import { assertOrderId } from "@/lib/auth/biz-guard";

const Body = z.object({
  orderId: z.string().uuid(),
  amount: moneyCents,
  method: z.enum(PAYMENT_METHODS).default("cash"),
  kind: z.enum(PAYMENT_KINDS).default("payment"),
  paidAt: rigaDate.nullish(),
  note: z.string().max(300).default(""),
  /** Создаётся формой при открытии: двойной клик или повтор после обрыва не создаёт второй платёж. */
  clientKey: z.string().min(8).max(80),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  await assertOrderId(s, b.orderId);
  if (b.paidAt && b.paidAt.getTime() > Date.now() + 36 * 3600_000) throw new HttpError(422, "Дата платежа в будущем: проверьте число");
  try {
    const r = await recordPayment({
      orderId: b.orderId, amountCents: b.amount, method: b.method, kind: b.kind, paidAt: b.paidAt ?? undefined, note: b.note,
      clientKey: b.clientKey, actor: { id: s.userId, name: s.name },
    });
    const [o] = await db().select({ total: schema.orders.total, paid: schema.orders.paid, prepaid: schema.orders.prepaid }).from(schema.orders).where(eq(schema.orders.id, b.orderId));
    return json({ payment: r.payment, duplicate: r.duplicate, order: o }, r.duplicate ? 200 : 201);
  } catch (e) {
    if (e instanceof PaymentError) throw new HttpError(e.message === "Заказ не найден" ? 404 : 422, e.message);
    throw e;
  }
});
