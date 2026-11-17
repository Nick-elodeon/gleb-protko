import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { deleteDraftExpense, getExpense, voidExpense } from "@/lib/billing/expenses";
import { actorOf, financeSession } from "../../../_lib";

/** Draft → deleted; confirmed → void with a reason (never a silent delete). */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Расход");
  const e = await getExpense(id);
  const s = await financeSession(true, e.business, "money.expenses");
  if (e.status === "draft") { await deleteDraftExpense(id, actorOf(s)); return json({ deleted: true }); }
  const b = await parseBody(req, z.object({ reason: z.string().trim().min(2).max(300) }));
  const r = await voidExpense(id, b.reason, actorOf(s));
  return json({ status: r.status });
});
