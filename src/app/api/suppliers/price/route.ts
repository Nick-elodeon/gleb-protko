import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { canSeeCost, estimatesSession } from "@/lib/estimates/service";
import { price } from "@/lib/suppliers/price";
import { SupplierError } from "@/lib/suppliers/http";
import { isFormulaSupplier, sellBy, supplierRulesOf } from "@/lib/suppliers/formula";
import { anwisList, anwisListPrice } from "@/lib/suppliers/anwis/pricelist";
import { anwisPurchase, anwisRulesOf, anwisSellBy } from "@/lib/suppliers/anwis/formula";
import { FormulaSetInput } from "@/lib/estimates/formulas/input";
import { anwisState, outdatedOf } from "@/lib/suppliers/anwis/check";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

const Body = z.object({
  supplier: z.enum(["zaluzi", "dextera", "anwis"]),
  product: z.string().min(1).max(120),
  choices: z.record(z.string().max(40), z.string().max(80)).default({}),
  /** Metres. */
  w: z.number().min(0.05).max(20),
  h: z.number().min(0.05).max(20),
  /** The estimate's frozen rules of THIS supplier (vat, markup, transport cents; own per supplier, owner 15.12). */
  rules: z.object({ vat: z.number(), markup: z.number(), transport: z.number() }).partial().optional(),
  /** ANWIS: the estimate's frozen rules (discount, markup; transport is a fee line of the estimate). */
  anwis: z.object({ discount: z.number(), markup: z.number(), transport: z.number() }).partial().optional(),
  /** «Правила расчёта»: the estimate's frozen calculation formulas (the supplier price slots); absent → version 1. */
  formulas: FormulaSetInput.optional(),
});

/**
 * The supplier's purchase price for one blind and the sell price by the estimate's formula. Read-only at the supplier (its price
 * calculator); nothing is ordered. Purchase and formula numbers only for people with the cost right.
 */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  const b = await parseBody(req, Body);
  if (b.supplier === "anwis") {
    // the price list in the repo: matrix cell of the next listed size + extras; nothing is asked from Anwis
    const l = anwisList();
    const a = anwisListPrice(b.product, b.choices, Math.round(b.w * 1000), Math.round(b.h * 1000));
    const st = await anwisState().catch(() => null);
    const r = anwisRulesOf(b.anwis);
    const ok = a.allowed && a.list !== null;
    const cost = canSeeCost(s);
    const sold = ok ? anwisSellBy(a.list!, r, b.formulas) : null;
    return json({
      allowed: ok, source: "pricelist", at: l.validFrom, edition: l.edition, choices: b.choices, why: a.why ?? null,
      ...(st && outdatedOf(st.fields, l) ? { note: "outdated" } : {}),
      sell: sold?.sell ?? null, charged: a.charged, skipped: a.skipped,
      ...(cost ? { purchase: ok ? anwisPurchase(a.list!, r) : null, list: a.list, fx: sold?.fx ?? null, extras: a.extras } : { purchase: null, list: null, fx: null, extras: [] }),
    });
  }
  let a;
  try { a = await price(b.supplier, b.product, b.choices, b.w, b.h); } catch (e) {
    if (e instanceof SupplierError) {
      const text = e.code === "off" ? t("suppliers.err.off") : e.code === "auth" ? t("suppliers.err.login") : e.code === "bad" ? t("suppliers.err.noProduct") : t("suppliers.err.noAnswer");
      throw new HttpError(e.code === "bad" ? 422 : 502, text);
    }
    throw e;
  }
  const r = supplierRulesOf(b.rules);
  const sold = a.purchase !== null && a.allowed ? sellBy(a.purchase, r, isFormulaSupplier(b.supplier) ? b.supplier : "zaluzi", b.formulas) : null;
  const sell = sold?.sell ?? null;
  const fx = sold?.fx ?? null;
  const cost = canSeeCost(s);
  return json({ ...a, sell, ...(cost ? { fx } : { purchase: null, list: null, fx: null }) });
});
