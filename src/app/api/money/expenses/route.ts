import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { saveExpense } from "@/lib/billing/expenses";
import { moneyCents } from "@/lib/homestory-schemas";
import { PAYMENT_METHODS } from "@/lib/crm/payments";
import { financeSession } from "../_lib";

const Body = z.object({
  id: z.string().uuid().nullish(), spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Дата: ГГГГ-ММ-ДД"), amount: moneyCents, vat: moneyCents.default(0),
  supplier: z.string().max(120).default(""), category: z.string().min(1).max(40), business: z.enum(["polar", "homestory"]).nullable().default(null),
  method: z.enum(PAYMENT_METHODS).default("card"), note: z.string().max(1000).default(""), clientKey: z.string().min(8).max(80).nullish(), correction: z.boolean().default(false),
});

/** Confirm a draft (from a receipt) or record an expense by hand. Over the threshold a non-approver gets «ждёт решения». */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  const s = await financeSession(true, b.business, "money.expenses");
  const r = await saveExpense(s, { id: b.id, spentOn: b.spentOn, amountCents: b.amount, vatCents: b.vat, supplier: b.supplier, category: b.category, business: b.business, method: b.method, note: b.note, clientKey: b.clientKey, correction: b.correction });
  return json({ id: r.expense.id, status: r.expense.status, approvalId: r.approvalId }, 201);
});
