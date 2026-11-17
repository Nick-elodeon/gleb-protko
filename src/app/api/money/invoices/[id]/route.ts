import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { deleteDraft, getInvoice, updateDraft } from "@/lib/billing/service";
import { moneyCents } from "@/lib/homestory-schemas";
import { actorOf, financeSession } from "../../_lib";

type P = { params: Promise<{ id: string }> };
const Line = z.object({ title: z.string().max(200), qty: z.number().positive().max(100000), unit: z.string().max(20).default("шт"), price: moneyCents });
const Patch = z.object({
  lines: z.array(Line).max(100).optional(), discountPercent: z.number().min(0).max(100).optional(), discountLabel: z.string().max(80).optional(),
  language: z.enum(["ru", "lv", "en"]).optional(), note: z.string().max(2000).optional(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  buyer: z.object({ name: z.string().max(200).optional(), regNo: z.string().max(40).optional(), vatNo: z.string().max(40).optional(), address: z.string().max(300).optional() }).optional(),
});

export const GET = route(async (_req: Request, { params }: P) => {
  const id = uuidParam((await params).id, "Счёт");
  const f = await getInvoice(id);
  await financeSession(false, f.invoice.business);
  return json(f);
});

export const PATCH = route(async (req: Request, { params }: P) => {
  const id = uuidParam((await params).id, "Счёт");
  const cur = await getInvoice(id);
  const s = await financeSession(true, cur.invoice.business);
  const b = await parseBody(req, Patch);
  const r = await updateDraft(id, { ...b, lines: b.lines?.map((l) => ({ title: l.title, qty: l.qty, unit: l.unit, priceCents: l.price })), buyer: b.buyer as never }, actorOf(s));
  return json(r);
});

export const DELETE = route(async (_req: Request, { params }: P) => {
  const id = uuidParam((await params).id, "Счёт");
  const cur = await getInvoice(id);
  const s = await financeSession(true, cur.invoice.business);
  await deleteDraft(id, actorOf(s));
  return json({ ok: true });
});
