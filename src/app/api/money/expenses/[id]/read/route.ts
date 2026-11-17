import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { getExpense } from "@/lib/billing/expenses";
import { readReceipt } from "@/lib/billing/receipt";
import { financeSession } from "../../../_lib";

const Body = z.object({ consent: z.boolean(), attest: z.boolean() });

/** «Распознать чек ИИ»: only with both explicit switches; without a key the answer is `manual`. */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Расход");
  const e = await getExpense(id);
  const s = await financeSession(true, e.business, "money.expenses");
  const b = await parseBody(req, Body);
  return json(await readReceipt(s, id, b));
});
