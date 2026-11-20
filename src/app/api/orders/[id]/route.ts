import { getSetting } from "@/lib/settings";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { moveOrder, orderMessage, logActivity } from "@/lib/crm/service";
import { channelConfigured } from "@/lib/crm/channels";
import { ORDER_STAGE_LABEL } from "@/lib/crm/constants";
import { assertOrder } from "@/lib/auth/biz-guard";
import { assertStageForKind, debtCents, stageWarnings, updateOrderFields } from "@/lib/orders";
import { OrderItemSchema, rigaDate } from "@/lib/homestory-schemas";

const STAGES = ["new", "measure", "quote", "prepaid", "pickup", "in_work", "ready", "delivery", "done", "cancelled"] as const;
const Body = z.object({
  stage: z.enum(STAGES).optional(),
  notify: z.boolean().optional(), text: z.string().max(2000).optional(),
  /** Клиенту написали вручную: скопировали текст (copied) или уже отправили (sent). Пишется в историю заказа. */
  manual: z.object({ how: z.enum(["copied", "sent"]), text: z.string().max(2000) }).optional(),
  address: z.string().max(300).optional(), note: z.string().max(2000).optional(),
  total: z.number().min(0).max(10_000_000).optional(), // paid/prepaid выводятся из журнала платежей (lib/crm/payments.ts)
  items: z.array(OrderItemSchema).max(40).optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  fabricStatus: z.string().max(20).nullable().optional(),
  measureAt: rigaDate.nullable().optional(), pickupAt: rigaDate.nullable().optional(), dueAt: rigaDate.nullable().optional(), deliveryAt: rigaDate.nullable().optional(),
});
type Ctx = { params: Promise<{ id: string }> };
const UUID = z.string().uuid();

async function loadOrder(idRaw: string) {
  const id = UUID.safeParse(idRaw);
  if (!id.success) throw new HttpError(404, "Заказ не найден");
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, id.data));
  if (!o) throw new HttpError(404, "Заказ не найден");
  return o;
}

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const cur = await loadOrder((await params).id);
  assertOrder(s, cur);
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  if (b.stage) assertStageForKind(cur.kind, b.stage); // до любых записей: частично применённого PATCH не бывает
  const { stage, notify, text, manual, ...fields } = b;
  await updateOrderFields(cur.id, fields, s.name);
  if (!stage) return json({ ok: true });
  const r = await moveOrder(cur.id, stage, { notify, text, actor: s.name });
  if (manual && r.order.stage === stage && cur.stage !== stage) {
    await logActivity(cur.contactId, "order", `Заказ №${cur.number}: клиенту ${manual.how === "sent" ? "отправлено вручную" : "подготовлено (скопировано)"} сообщение: «${manual.text.slice(0, 200)}»`, { business: "homestory", ref: `order:${cur.id}`, actor: s.name });
  }
  return json(r);
});

/** Предпросмотр: текст клиенту для этапа, предупреждения (долг, нет предоплаты), можно ли слать из панели. */
export const GET = route(async (req: Request, { params }: Ctx) => {
  await requireSession("viewer");
  const o = await loadOrder((await params).id);
  const stage = new URL(req.url).searchParams.get("stage");
  if (!stage || !(STAGES as readonly string[]).includes(stage)) throw new HttpError(400, "Не указан этап");
  const st = stage as (typeof STAGES)[number];
  const [c] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, o.contactId));
  let allowed = true, reason: string | null = null;
  try { assertStageForKind(o.kind, st); } catch (e) { allowed = false; reason = (e as Error).message; }
  return json({
    text: c ? orderMessage(o, c, st, await getSetting("homestory.reviewUrl")) : null, label: ORDER_STAGE_LABEL[st], allowed, reason,
    warnings: stageWarnings(o, st), debtCents: debtCents(o), channelReady: channelConfigured("homestory", c?.phone ? "whatsapp" : "email"),
    phone: c?.phone ?? null,
  });
});
