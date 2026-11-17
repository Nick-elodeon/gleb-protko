import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { confirmExact, exactPlan } from "@/lib/bank/service";
import { financeSession } from "../../../../_lib";

const Body = z.object({ dryRun: z.boolean().default(false) });

/** «Подтвердить все точные»: only invoice number + exact balance. `dryRun` returns the plan without changing anything. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Выписка");
  const s = await financeSession(true, null, "money.bank");
  const b = await parseBody(req, Body);
  if (b.dryRun) { const p = await exactPlan(s, id); return json({ count: p.count, cents: p.cents }); }
  return json(await confirmExact(s, id));
});
