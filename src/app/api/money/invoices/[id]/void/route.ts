import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { getInvoice, voidInvoice } from "@/lib/billing/service";
import { actorOf, financeSession } from "../../../_lib";

export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Счёт");
  const s = await financeSession(true, (await getInvoice(id)).invoice.business);
  const b = await parseBody(req, z.object({ reason: z.string().trim().min(2).max(300) }));
  const r = await voidInvoice(id, b.reason, actorOf(s));
  return json({ creditId: r.credit.invoice.id, creditNumber: r.credit.invoice.number });
});
