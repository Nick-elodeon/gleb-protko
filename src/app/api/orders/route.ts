import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { createOrder, findOrCreateContact } from "@/lib/crm/service";
import { assertOrder } from "@/lib/auth/biz-guard";
import { OrderItemSchema, rigaDate } from "@/lib/homestory-schemas";
import { assertContactBiz, assertDealId } from "@/lib/auth/biz-guard";

const Body = z.object({
  kind: z.enum(["cleaning", "sewing"]),
  contactId: z.string().uuid().optional(),
  contact: z.object({ name: z.string().min(1).max(120), phone: z.string().max(30).optional(), email: z.string().email().optional() }).optional(),
  address: z.string().max(300).default(""), items: z.array(OrderItemSchema).max(30).default([]), total: z.number().min(0).max(10_000_000).default(0),
  measureAt: rigaDate.nullish(), pickupAt: rigaDate.nullish(),
  note: z.string().max(2000).default(""), dealId: z.string().uuid().nullish(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  assertOrder(s, { assigneeId: s.userId });
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  await assertContactBiz(s, b.contactId);
  await assertDealId(s, b.dealId);
  let contactId = b.contactId;
  if (contactId) {
    const [c] = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, contactId));
    if (!c) throw new HttpError(404, "Клиент не найден: возможно, его удалили. Выберите клиента заново.");
  } else {
    if (!b.contact) throw new HttpError(422, "Укажите клиента: имя и телефон");
    contactId = (await findOrCreateContact("homestory", "phone", b.contact)).id;
  }
  const order = await createOrder({
    kind: b.kind, contactId, address: b.address, items: b.items, total: String(b.total), note: b.note, dealId: b.dealId ?? null,
    measureAt: b.measureAt ?? null, pickupAt: b.pickupAt ?? null,
    stage: b.kind === "sewing" && b.measureAt ? "measure" : b.kind === "cleaning" && b.pickupAt ? "pickup" : "new", assigneeId: s.userId, actor: s.name,
  });
  return json({ order });
});
