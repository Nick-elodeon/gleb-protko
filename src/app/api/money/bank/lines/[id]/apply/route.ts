import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { applyLine } from "@/lib/bank/service";
import { financeSession } from "../../../../_lib";

const Body = z.object({ type: z.enum(["invoice", "order"]), targetId: z.string().uuid("Неверный идентификатор счёта или заказа") });

/** Apply an incoming line to an invoice / an order: an ordinary payment (source «банк»), idempotent, never twice. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Строка выписки");
  const s = await financeSession(true, null, "money.bank");
  const b = await parseBody(req, Body);
  const r = await applyLine(s, id, { type: b.type, id: b.targetId });
  return json(r, r.duplicate ? 200 : 201);
});
