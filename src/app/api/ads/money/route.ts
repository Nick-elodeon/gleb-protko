import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { saveMoneySettings, setPlatformInvoice } from "@/lib/marketing/money-settings";

/** M1-8: answers of the owner (VAT share, legal entity, payer) and the mark «Это счёт платформы» on an expense. */
export const PUT = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await saveMoneySettings(s, await req.json());
  return json({ ok: true });
});
export const PATCH = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = z.object({ expenseId: z.string().uuid(), platformInvoice: z.boolean() }).parse(await req.json());
  await setPlatformInvoice(s, b.expenseId, b.platformInvoice);
  return json({ ok: true });
});
