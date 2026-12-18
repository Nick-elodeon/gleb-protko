import { z } from "zod";
import { HttpError } from "@/lib/auth";
import { t } from "@/i18n";
import { route, json, parseBody } from "@/lib/http";
import { canSeeCost, estimatesSession, listCatalogAll } from "@/lib/estimates/service";
import { applySupplier, loadSupplierRules, previewSupplier, resetRowPrice, setRowBuy, setRowFormula } from "@/lib/estimates/supplier-price/service";

export const dynamic = "force-dynamic";

/** The suppliers' price rules («закупка × 3» for all of a supplier's rows). */
export const GET = route(async () => {
  await estimatesSession(false);
  return json({ rules: await loadSupplierRules() });
});

const Rule = z.object({ text: z.string().min(1).max(300), coef: z.number().gt(0).max(100) });
const key = z.string().regex(/^[a-z0-9_-]{1,40}$/);
const Op = z.discriminatedUnion("op", [
  /** «Было → стало» of a rule, nothing saved. */
  z.object({ op: z.literal("preview"), supplier: key, rule: Rule }),
  /** Save the rule and recalculate the supplier's rows (hand prices / own formulas stay). */
  z.object({ op: z.literal("apply"), supplier: key, rule: Rule }),
  /** The formula of one row (null = the supplier's rule again). */
  z.object({ op: z.literal("row"), id: z.string().uuid(), text: z.string().max(300).nullable() }),
  /** The supplier's price of a roll / a cut (cents, purchase). Needs the cost right. */
  z.object({ op: z.literal("buy"), id: z.string().uuid(), roll: z.number().int().min(0).max(100_000_000).nullable().optional(), cut: z.number().int().min(0).max(100_000_000).nullable().optional() }),
  /** «Вернуть расчёт»: a hand price goes. */
  z.object({ op: z.literal("reset"), id: z.string().uuid() }),
]);

/** Edits (owner / estimator). Saved estimates keep their price snapshots: nothing here changes them. */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  const b = await parseBody(req, Op);
  if (b.op === "preview") return json(await previewSupplier(b.supplier, b.rule));
  if (b.op === "apply") return json({ ...(await applySupplier(b.supplier, b.rule, s.name)), rules: await loadSupplierRules() });
  if (b.op === "buy" && !canSeeCost(s)) throw new HttpError(403, t("estimates.api.deny"));
  if (b.op === "row") await setRowFormula(b.id, b.text);
  else if (b.op === "buy") await setRowBuy(b.id, { roll: b.roll, cut: b.cut });
  else await resetRowPrice(b.id);
  return json({ item: (await listCatalogAll(canSeeCost(s))).find((r) => r.id === b.id) });
});
