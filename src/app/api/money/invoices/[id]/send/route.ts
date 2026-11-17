import { route, json, uuidParam } from "@/lib/http";
import { getInvoice } from "@/lib/billing/service";
import { sendInvoice } from "@/lib/billing/send";
import { financeSession } from "../../../_lib";

/** «Отправить клиенту»: an approver sends now; anyone else asks the approval `outbox.send`. */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Счёт");
  const s = await financeSession(true, (await getInvoice(id)).invoice.business);
  const r = await sendInvoice(s, id);
  return json(r.status === "sent" ? { status: "sent", via: r.delivery.via, url: r.delivery.url, text: r.delivery.text, taskId: r.delivery.taskId } : { status: "approval", approvalId: r.approvalId });
});
