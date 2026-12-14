import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { canSeeCost, estimatesSession } from "@/lib/estimates/service";
import { price } from "@/lib/suppliers/price";
import { SupplierError } from "@/lib/suppliers/http";
import { sellCents, supplierFx, supplierRulesOf } from "@/lib/suppliers/formula";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

const Body = z.object({
  supplier: z.enum(["zaluzi", "dextera"]),
  product: z.string().min(1).max(120),
  choices: z.record(z.string().max(40), z.string().max(80)).default({}),
  /** Metres. */
  w: z.number().min(0.05).max(20),
  h: z.number().min(0.05).max(20),
  /** The estimate's frozen supplier rules (vat, markup, transport cents). */
  rules: z.object({ vat: z.number(), markup: z.number(), transport: z.number() }).partial().optional(),
});

/**
 * The supplier's purchase price for one blind and the sell price by the estimate's formula. Read-only at the supplier (its price
 * calculator); nothing is ordered. Purchase and formula numbers only for people with the cost right.
 */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  const b = await parseBody(req, Body);
  let a;
  try { a = await price(b.supplier, b.product, b.choices, b.w, b.h); } catch (e) {
    if (e instanceof SupplierError) {
      const text = e.code === "off" ? t("suppliers.err.off") : e.code === "auth" ? t("suppliers.err.login") : e.code === "bad" ? t("suppliers.err.noProduct") : t("suppliers.err.noAnswer");
      throw new HttpError(e.code === "bad" ? 422 : 502, text);
    }
    throw e;
  }
  const r = supplierRulesOf(b.rules);
  const sell = a.purchase !== null && a.allowed ? sellCents(a.purchase, r) : null;
  const fx = a.purchase !== null && a.allowed ? supplierFx(a.purchase, r) : null;
  const cost = canSeeCost(s);
  return json({ ...a, sell, ...(cost ? { fx } : { purchase: null, list: null, fx: null }) });
});
