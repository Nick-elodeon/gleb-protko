import { route, json, uuidParam } from "@/lib/http";
import { getInvoice } from "@/lib/billing/service";
import { issueInvoiceLink } from "@/lib/billing/public";
import { actorOf, financeSession } from "../../../_lib";

/** A fresh client link `/i/<token>` (the previous link of this invoice is closed; the token is shown once). */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Счёт");
  const s = await financeSession(true, (await getInvoice(id)).invoice.business);
  const l = await issueInvoiceLink(id, actorOf(s));
  return json({ url: l.url }, 201);
});
