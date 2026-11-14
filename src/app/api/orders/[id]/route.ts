import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { moveOrder, orderMessage } from "@/lib/crm/service";

const dt = z.string().datetime({ offset: true }).nullable();
const Body = z.object({
  stage: z.enum(["new", "measure", "quote", "prepaid", "pickup", "in_work", "ready", "delivery", "done", "cancelled"]).optional(),
  notify: z.boolean().optional(), text: z.string().max(2000).optional(),
  address: z.string().max(300).optional(), note: z.string().max(2000).optional(),
  total: z.number().min(0).optional(), prepaid: z.number().min(0).optional(), paid: z.number().min(0).optional(),
  measureAt: dt.optional(), pickupAt: dt.optional(), dueAt: dt.optional(), deliveryAt: dt.optional(),
});
type Ctx = { params: Promise<{ id: string }> };
const d = (v: string | null | undefined) => (v === undefined ? undefined : v ? new Date(v) : null);

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const b = Body.parse(await req.json());
  const [exists] = await db().select({ id: schema.orders.id }).from(schema.orders).where(eq(schema.orders.id, id));
  if (!exists) throw new HttpError(404, "Заказ не найден");
  const fields = Object.fromEntries(Object.entries({
    address: b.address, note: b.note,
    total: b.total?.toString(), prepaid: b.prepaid?.toString(), paid: b.paid?.toString(),
    measureAt: d(b.measureAt), pickupAt: d(b.pickupAt), dueAt: d(b.dueAt), deliveryAt: d(b.deliveryAt),
  }).filter(([, v]) => v !== undefined));
  if (Object.keys(fields).length) await db().update(schema.orders).set(fields).where(eq(schema.orders.id, id));
  if (b.stage) return json(await moveOrder(id, b.stage, { notify: b.notify, text: b.text, actor: s.name }));
  return json({ ok: true });
});

/** Preview the client message for a stage (shown before moving). */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireSession("viewer");
  const { id } = await params;
  const stage = new URL(req.url).searchParams.get("stage") as never;
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, id));
  const [c] = o ? await db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId)) : [];
  return json({ text: o && c ? orderMessage(o, c, stage) : null });
});
