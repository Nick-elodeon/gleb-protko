import { route, json, uuidParam } from "@/lib/http";
import { deleteStatement } from "@/lib/bank/service";
import { financeSession } from "../../../_lib";

/** Delete a statement loaded by mistake (only while nothing of it is applied). */
export const DELETE = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Выписка");
  const s = await financeSession(true, null, "money.bank");
  await deleteStatement(s, id);
  return json({ ok: true });
});
