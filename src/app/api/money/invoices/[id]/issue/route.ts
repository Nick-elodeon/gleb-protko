import { route, json, uuidParam } from "@/lib/http";
import { getInvoice, issueInvoice } from "@/lib/billing/service";
import { actorOf, financeSession } from "../../../_lib";

export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Счёт");
  const s = await financeSession(true, (await getInvoice(id)).invoice.business);
  const r = await issueInvoice(id, actorOf(s));
  return json({ number: r.full.invoice.number, already: r.already, warning: r.warning });
});
