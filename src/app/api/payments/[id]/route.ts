import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { PaymentError, voidPayment } from "@/lib/crm/payments";
import { assertPaymentId } from "@/lib/auth/biz-guard";

const Body = z.object({ reason: z.string().trim().min(3, "Укажите причину отмены (хотя бы несколько слов)").max(300) });

/** Отмена ошибочного платежа (void): строка остаётся в журнале, из сумм исчезает. Владелец и редактор. */
export const DELETE = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("editor");
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) throw new HttpError(404, "Платёж не найден");
  await assertPaymentId(s, id);
  const b = Body.parse(await req.json().catch(() => ({})));
  try {
    const p = await voidPayment(id, { reason: b.reason, actor: { id: s.userId, name: s.name } });
    return json({ payment: p });
  } catch (e) {
    if (e instanceof PaymentError) throw new HttpError(e.message === "Платёж не найден" ? 404 : 422, e.message);
    throw e;
  }
});
