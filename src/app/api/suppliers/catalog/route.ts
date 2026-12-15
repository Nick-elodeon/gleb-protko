import { route, json } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { estimatesSession } from "@/lib/estimates/service";
import { accountViews } from "@/lib/suppliers/accounts";
import { listProducts, productRow, productView } from "@/lib/suppliers/catalog";
import { anwisProducts, anwisView } from "@/lib/suppliers/anwis/pricelist";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/**
 * «Цена от поставщика» (estimate editor): without `supplier` — which suppliers are connected; with `supplier` — its products for the
 * picker; with `product` too — the product's choices (fields, options, colours / fabrics, defaults). Estimate writers only.
 */
export const GET = route(async (req: Request) => {
  await estimatesSession(true);
  const u = new URL(req.url);
  const s = u.searchParams.get("supplier");
  // ANWIS needs no login: its prices come from its published price list (always available)
  const accounts = [...(await accountViews()).map((a) => ({ supplier: a.supplier as string, name: a.name, status: a.status })), { supplier: "anwis", name: "Anwis", status: "ok" as const }];
  if (!s) return json({ accounts });
  if (s === "anwis") {
    const key = u.searchParams.get("product");
    if (!key) return json({ accounts, products: anwisProducts() });
    const v = anwisView(key);
    if (!v) throw new HttpError(404, t("suppliers.err.noProduct"));
    return json({ product: v });
  }
  if (s !== "zaluzi" && s !== "dextera") throw new HttpError(422, t("suppliers.err.unknown"));
  const key = u.searchParams.get("product");
  if (!key) return json({ accounts, products: await listProducts(s) });
  const r = await productRow(s, key);
  if (!r) throw new HttpError(404, t("suppliers.err.noProduct"));
  return json({ product: productView(r) });
});
