/**
 * What a supplier product IS for an estimate (pure, browser and server): the blind kind of a catalog product (from its path /
 * category, any supplier) and the estimate line's name for it, as the sheets write it. One place for the dialog «Цена от
 * поставщика» and for a blind understood from a description, so both make the same line.
 */
import type { BlindType } from "../estimates/smart/types";

/** Products that are not a blind of their own (fabric by the metre, rails, accessories, shutters, awnings, nets…). */
const NOT_A_BLIND = /ткани|под размер|направляющ|profile only|fabric only|карниз|shutter|grille|awning|маркиз|москит|insect|зимн\p{L}* сад|панельн|roman|римск/iu;

/** The blind kind of a supplier product by its path / category / title; null = not a blind (or a roman blind, sewn by us). */
export function blindKindOfProduct(p: { kind?: string; path?: string[]; title?: string }): BlindType | null {
  const s = [p.kind ?? "", ...(p.path ?? []), p.title ?? ""].join(" · ");
  if (NOT_A_BLIND.test(s)) return null;
  if (/плисс|pleat|plis/iu.test(s)) return "plise";
  if (/duolight|d\/n|day.?night|zebra|день.?ночь/iu.test(s)) return "zebra";
  if (/кассетн|cassette/iu.test(s) && /рол|roller/iu.test(s)) return "kasete";
  if (/рольштор|roller blind|мансард/iu.test(s)) return "rullo";
  if (/wooden|дерев|bamboo|бамбук/iu.test(s)) return "koka";
  if (/горизонт|scandinavian|venetian|alumin/iu.test(s)) return "alu";
  if (/вертикал|vertical/iu.test(s)) return "vert";
  return null;
}

/** The estimate line's name by the product kind (the sheet's words). */
export function lineName(kind: string): string {
  const k = kind.toLowerCase();
  if (/day.?night|day & night|impresja|день|zebra|d\/n|duolight/.test(k)) return "D/N žalūzija";
  if (/кассет|cassette/.test(k)) return "Kasešu žalūzija";
  if (/рол|roller|rullo/.test(k)) return "Rullo žalūzija";
  if (/плисс|pleat|plis/.test(k)) return "Plisētas žalūzijas";
  if (/вертик|vertical/.test(k)) return "Vertikālā žalūzija";
  if (/дерев|wood|koka/.test(k)) return "Koka žalūzija";
  if (/москит|net/.test(k)) return "Moskītu tīkls";
  if (/римск|roman/.test(k)) return "Romiešu žalūzija";
  return "Žalūzija";
}

/** The supplier's name as the owner knows it (lines, questions). */
export const supplierName = (s: string) => ({ zaluzi: "ZALUZI.LV", dextera: "Dextera" } as Record<string, string>)[s] ?? s;
