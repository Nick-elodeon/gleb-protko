/**
 * The «почему» card of a line as the person sees it now (owner 16.12, №439 tulle «Audums Peri Tull»): the stored explanation was
 * written by the smart fill when the line was suggested (`why`, frozen with the estimate's `rules_snap`), so a line whose quantity or
 * price was typed over showed the old arithmetic («… → 9.3 м; цены нет — впишите») next to 9,20 м × 18,00 €. Here:
 *  - a hand-typed line starts with what it really holds, from the line itself: «Вписано вручную: 9,20 м × 18,00 € − 50% = 82,80 €»;
 *  - then «Расчёт системы» — the suggested value from the stored suggestion (`sv`), the formula (`fx`) when there is no text, and the
 *    stored explanation — clearly what «вернуть расчёт» gives;
 *  - a line with a price never says the price is missing (those clauses are cut from the stored text);
 *  - a line whose system value the current rules would compute differently says it was computed by the rules of the estimate's day.
 * An untouched line keeps its explanation as it was. Pure: browser and server.
 */
import WHY from "./smart/why.ru.json";
import { t } from "@/i18n";
import { fmtMoney } from "@/lib/money";
import { evalFormula, originalFx, renderFx, type Fx } from "./formula";
import { qtyText } from "./ui";

const W = WHY as Record<string, string>;
/** Clauses of the smart fill that say a price is missing: «; цены нет — впишите», « — цену впишите». */
const PRICE_MISSING = [W["needs.price"], W["needs.priceTail"]].filter(Boolean).flatMap((s) => [s, s.replace(/^[;\s—-]+/, "")]).filter(Boolean)
  .sort((a, b) => b.length - a.length);

/** The stored explanation without «цены нет — впишите» (a line that has a price). */
export function stripPriceMissing(why: string): string {
  let s = why;
  for (const p of PRICE_MISSING) s = s.split(p).join("");
  return s.replace(/^[\s;,—-]+/, "").replace(/[\s;,]+$/, "").replace(/\s{2,}/g, " ").trim();
}

export type HintLine = {
  /** The stored explanation of the smart fill. */
  why?: string | null;
  /** What the line holds now: quantity, price (cents), discount %, total (cents). */
  qty: number;
  price: number;
  discount?: number;
  total: number;
  /** The quantity / price were typed (the cell holds a value of its own, not «auto»). */
  qtyHand: boolean;
  priceHand: boolean;
  /** The system's value («вернуть расчёт»): the stored suggestion, else the automatic value. */
  sysQty?: number | null;
  sysPrice?: number | null;
  /** The quantity's automatic formula (shown when there is no stored text). */
  fx?: Fx | null;
  /** Unit after the quantity (м, шт.). */
  unit: string;
  metres: boolean;
  /** The line is a sum in euros (the montage): no «qty × price». */
  sum?: boolean;
  /** The system value was computed by the estimate's frozen rules and the current rules give another number. */
  oldRules?: boolean;
};

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/** The formula of the system value with its result («⌈4.5 × 2 + 0.26⌉₀.₁ = 9.3»), or "" when it does not evaluate. */
function fxText(fx: Fx | null | undefined, eurUnit: boolean): string {
  const o = originalFx(fx);
  if (!o) return "";
  try {
    const src = renderFx(o);
    const v = evalFormula(src);
    return `${src} = ${eurUnit ? (Math.round(v * 100) / 100).toFixed(2).replace(".", ",") : qtyText(v, false)}`;
  } catch { return ""; }
}

/** The card text of a line (null — nothing to say). */
export function lineHint(h: HintLine): string | null {
  const stored = h.why?.trim() ? (h.price > 0 ? stripPriceMissing(h.why) : h.why.trim()) : "";
  const qtyEdited = !h.sum && h.qtyHand && h.sysQty != null && !near(h.qty, h.sysQty);
  const priceEdited = h.priceHand && h.sysPrice != null && h.price !== h.sysPrice;
  const old = h.oldRules ? t("estimates.why.oldRules") : "";
  if (!qtyEdited && !priceEdited) {
    const parts = [stored, old].filter(Boolean);
    return parts.length ? parts.join(" — ") : null;
  }
  const disc = h.discount && h.discount > 0 ? ` − ${String(h.discount).replace(".", ",")}%` : "";
  const calc = h.sum ? eur(h.price) : `${qtyText(h.qty, h.metres)} ${h.unit} × ${eur(h.price)}${disc} = ${eur(h.total)}`;
  const hand = t("estimates.why.hand", { calc });
  // the system value: from the stored suggestion, its price only when the system had one and the price was typed over
  let value = "";
  if (h.sum) value = h.sysPrice != null ? eur(h.sysPrice) : "";
  else if (h.sysQty != null) value = `${qtyText(h.sysQty, h.metres)} ${h.unit}${priceEdited && h.sysPrice ? ` × ${eur(h.sysPrice)}` : ""}`;
  else if (priceEdited && h.sysPrice) value = eur(h.sysPrice);
  const how = stored || fxText(h.fx, !!h.sum);
  const sys = value || how ? t("estimates.why.system", { back: t("estimates.ui.backToCalc"), value: [value, how].filter(Boolean).join(" — ") }) : "";
  return [hand, sys, old ? `(${old})` : ""].filter(Boolean).join("\n");
}
