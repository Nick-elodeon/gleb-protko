import { route, json, uuidParam } from "@/lib/http";
import { getInvoice } from "@/lib/billing/service";
import { createPaymentLink } from "@/lib/billing/paylink";
import { actorOf, financeSession } from "../../../_lib";

export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Счёт");
  const s = await financeSession(true, (await getInvoice(id)).invoice.business, "money.paylink");
  const l = await createPaymentLink(id, actorOf(s));
  return json({ url: l.url, provider: l.provider }, 201);
});
