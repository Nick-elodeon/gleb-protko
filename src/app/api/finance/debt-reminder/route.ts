import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { emit } from "@/lib/crm/events";
import { debtReminderRefKey, registerRules } from "@/lib/crm/rules";
import { toCents } from "@/lib/money";
import { withTx, userActor } from "@/lib/mutate";
import { ymd } from "@/lib/time";
import { kickEngine } from "@/lib/engine/kick";
import { engineOwns } from "@/lib/engine/flags";
import { assertOrder } from "@/lib/auth/biz-guard";

const Body = z.object({ orderId: z.string().uuid(), text: z.string().trim().max(2000).optional() });

/** «Напомнить о долге» on /finance: puts a ready text into «К отправке» (one task per order and day). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, b.orderId));
  if (!o) throw new HttpError(404, "Заказ не найден: возможно, его удалили. Обновите страницу.");
  assertOrder(s, o);
  const debt = toCents(o.total) - toCents(o.paid);
  if (debt <= 0) throw new HttpError(409, "По заказу нет долга: он уже оплачен полностью.");
  const refKey = debtReminderRefKey(o.id);
  const find = async () => (await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey)))[0];
  if (await find()) return json({ taskId: (await find())!.id, duplicate: true });
  // Wave 2A: the request is an event (transactional outbox); the legacy bus runs in parallel until money.debt_reminder is switched.
  await withTx((tx) => emit(tx, "debt.reminder_requested", {
    data: { orderId: o.id, text: b.text || undefined }, entity: { type: "order", id: o.id }, business: "homestory",
    actor: userActor(s.userId), dedupeKey: `debt.reminder_requested:${o.id}:${ymd(new Date())}`,
  }));
  registerRules();
  await emit("debt_reminder", { orderId: o.id, contactId: o.contactId, amountCents: debt, text: b.text || undefined, actor: s.name });
  await kickEngine();
  let t = await find();
  // The engine owns the rule and runs in the worker (polls every 2 s): wait a few seconds for the task.
  if (!t && (await engineOwns("money.debt_reminder"))) {
    for (let i = 0; i < 40 && !t; i++) { await new Promise((r) => setTimeout(r, 200)); t = await find(); }
  }
  if (!t) throw new HttpError(500, "Не удалось создать задачу. Попробуйте ещё раз.");
  return json({ taskId: t.id, duplicate: false });
});
