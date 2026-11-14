import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createOrder, findOrCreateContact } from "@/lib/crm/service";

const Item = z.object({ room: z.string().max(80), windows: z.number().int().min(0).max(50), widthCm: z.number().optional(), heightCm: z.number().optional(), fabric: z.string().max(120).optional(), kind: z.string().max(80), price: z.number().optional() });
const Body = z.object({
  kind: z.enum(["cleaning", "sewing"]),
  contactId: z.string().uuid().optional(),
  contact: z.object({ name: z.string().min(1).max(120), phone: z.string().max(30).optional(), email: z.string().email().optional() }).optional(),
  address: z.string().max(300).default(""), items: z.array(Item).max(30).default([]), total: z.number().min(0).default(0),
  measureAt: z.string().datetime({ offset: true }).nullish(), pickupAt: z.string().datetime({ offset: true }).nullish(),
  note: z.string().max(2000).default(""), dealId: z.string().uuid().nullish(),
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json());
  let contactId = b.contactId;
  if (!contactId) {
    if (!b.contact) throw new Error("Нужен клиент");
    contactId = (await findOrCreateContact("homestory", "phone", b.contact)).id;
  }
  const order = await createOrder({
    kind: b.kind, contactId, address: b.address, items: b.items, total: String(b.total), note: b.note, dealId: b.dealId ?? null,
    measureAt: b.measureAt ? new Date(b.measureAt) : null, pickupAt: b.pickupAt ? new Date(b.pickupAt) : null,
    stage: b.measureAt ? "measure" : b.pickupAt ? "pickup" : "new", assigneeId: s.userId, actor: s.name,
  });
  return json({ order });
});
