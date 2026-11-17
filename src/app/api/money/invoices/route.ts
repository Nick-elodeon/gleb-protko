import { z } from "zod";
import { HttpError } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { createDraft, createFromOrder, createFromQuote, listInvoices } from "@/lib/billing/service";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { moneyCents } from "@/lib/homestory-schemas";
import { actorOf, financeSession } from "../_lib";

const Line = z.object({ title: z.string().trim().min(1).max(200), qty: z.number().positive().max(100000), unit: z.string().max(20).default("шт"), price: moneyCents });
const Body = z.discriminatedUnion("from", [
  z.object({ from: z.literal("quote"), quoteId: z.string().uuid() }),
  z.object({ from: z.literal("order"), orderId: z.string().uuid() }),
  z.object({
    from: z.literal("manual"), business: z.enum(["polar", "homestory"]), contactId: z.string().uuid(), lines: z.array(Line).min(1).max(100),
    discountPercent: z.number().min(0).max(100).default(0), language: z.enum(["ru", "lv", "en"]).optional(), note: z.string().max(2000).default(""),
  }),
]);

/** «Выставить счёт»: from a quote / an order (one click) or by hand. Creates a DRAFT; the number appears at «Выставить». */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  if (b.from === "quote") {
    const [q] = await db().select({ id: schema.quotes.id }).from(schema.quotes).where(eq(schema.quotes.id, b.quoteId));
    if (!q) throw new HttpError(404, "КП не найдено.");
    const s = await financeSession(true, "homestory");
    const r = await createFromQuote(b.quoteId, actorOf(s));
    return json({ id: r.invoice.id, created: r.created }, r.created ? 201 : 200);
  }
  if (b.from === "order") {
    const s = await financeSession(true, "homestory");
    const r = await createFromOrder(b.orderId, actorOf(s));
    return json({ id: r.invoice.id, created: r.created }, r.created ? 201 : 200);
  }
  const s = await financeSession(true, b.business);
  const r = await createDraft({
    business: b.business, contactId: b.contactId, lines: b.lines.map((l) => ({ title: l.title, qty: l.qty, unit: l.unit, priceCents: l.price })),
    discountPercent: b.discountPercent, language: b.language, note: b.note,
  }, actorOf(s));
  return json({ id: r.invoice.id, created: true }, 201);
});

export const GET = route(async (req: Request) => {
  const s = await financeSession(false);
  const q = new URL(req.url).searchParams;
  const business = q.get("business");
  const rows = await listInvoices({ business: business === "polar" || business === "homestory" ? business : undefined, status: q.get("status") ?? undefined, contactId: q.get("contactId") ? uuidParam(q.get("contactId")) : undefined });
  return json({ invoices: rows.filter((r) => s.businesses.includes(r.business)).map((r) => ({ id: r.id, number: r.number, status: r.status, totalCents: r.totalCents, paidCents: r.paidCents })) });
});
