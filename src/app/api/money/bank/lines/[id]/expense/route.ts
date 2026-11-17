import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { createExpenseFromLine, linkExpenseToLine } from "@/lib/bank/service";
import { financeSession } from "../../../../_lib";

const Body = z.union([
  z.object({ expenseId: z.string().uuid("Неверный идентификатор расхода") }),
  z.object({ category: z.string().min(1).max(40), business: z.enum(["polar", "homestory"]).nullable().optional() }),
]);

/** Outgoing line: link an existing expense (`expenseId`) or create one from the line (`category`). */
export const POST = route(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const id = uuidParam((await params).id, "Строка выписки");
  const s = await financeSession(true, null, "money.bank");
  const b = await parseBody(req, Body);
  if ("expenseId" in b) { await linkExpenseToLine(s, id, b.expenseId); return json({ expenseId: b.expenseId, status: "linked", approvalId: null }); }
  return json(await createExpenseFromLine(s, id, { category: b.category, business: b.business }), 201);
});
