import { route, json, uuidParam } from "@/lib/http";
import { reopenLine } from "@/lib/bank/service";
import { financeSession } from "../../../../_lib";

/** Return a line marked «не относится к бизнесу» to the work list. */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Строка выписки");
  const s = await financeSession(true, null, "money.bank");
  await reopenLine(s, id);
  return json({ ok: true });
});
