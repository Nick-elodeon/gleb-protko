import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { getInvoice, markInvoicePaid } from "@/lib/billing/service";
import { PAYMENT_METHODS } from "@/lib/crm/payments";
import { moneyCents, rigaDate } from "@/lib/homestory-schemas";
import { financeSession, nameOf } from "../../../_lib";

const Body = z.object({
  amount: moneyCents.optional(), method: z.enum(PAYMENT_METHODS).default("transfer"), paidAt: rigaDate.nullish(), note: z.string().max(300).default(""),
  clientKey: z.string().min(8).max(80).optional(),
});

/** «Отметить оплачено»: a payment in the journal for this invoice (whole remaining amount by default). */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Счёт");
  const s = await financeSession(true, (await getInvoice(id)).invoice.business);
  const b = await parseBody(req, Body);
  const r = await markInvoicePaid(id, { amountCents: b.amount, method: b.method, paidAt: b.paidAt ?? undefined, note: b.note, clientKey: b.clientKey }, nameOf(s));
  const { invoice } = await getInvoice(id);
  return json({ duplicate: r.duplicate, status: invoice.status, paidCents: invoice.paidCents }, r.duplicate ? 200 : 201);
});
