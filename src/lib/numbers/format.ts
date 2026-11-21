import { intlLocale } from "@/i18n";

/** Number formats of owner screens: separators of the user language (ru-RU / lv-LV), a non-breaking space before «€». Pure. */

const ru = (x: number, d: number) => x.toLocaleString(intlLocale(), { minimumFractionDigits: d, maximumFractionDigits: d });

/** Euros -> text. Whole amounts without cents from 100 €; small and unit prices keep cents; a non-zero price never shows as «0,00 €» (B5): `eur(0.018)` = «0,02 €». */
export function eur(euros: number | null | undefined): string {
  if (euros == null || !Number.isFinite(euros)) return "—";
  const a = Math.abs(euros);
  if (a === 0) return "0 €";
  if (a >= 100) return `${ru(euros, Math.abs(euros - Math.round(euros)) < 0.005 ? 0 : 2)} €`;
  if (a < 0.005) return `${ru(euros, 3)} €`;
  return `${ru(euros, 2)} €`;
}
/** Cents -> text (same rules). */
export const eurC = (cents: number | null | undefined): string => (cents == null ? "—" : eur(cents / 100));
export const count = (n: number | null | undefined): string => (n == null ? "—" : n.toLocaleString(intlLocale()));
