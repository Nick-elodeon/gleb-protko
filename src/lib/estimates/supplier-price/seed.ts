/**
 * Supplier price lists as seed files (owner 18.12): Angelo Decor now, Ridex later — ONE line per file in SUPPLIER_SEEDS below. Every
 * file has the same shape (`SupplierSeedFile`); rows are inserted once (by their stable code) and never overwritten: a row a person
 * changed (`origin=manual`) or that exists already is skipped. The supplier's price rule (formula) is created once, too.
 */
import angelo from "./data/angelo-2026-10.json";
import ridex2026 from "./data/ridex-2026.json";
import ridex2025 from "./data/ridex-2025.json";
import iks from "./data/iks-2026-01.json";
import litena from "./data/litena-2026-06.json";
import homemv from "./data/homemv-toptextil.json";
import dessi from "./data/dessi-2026.json";
import fabriella from "./data/fabriella-2026.json";
import artdekor from "./data/artdekor-2026-04.json";

export type SupplierSeedRow = {
  /** Supplier key of the row; absent = the file's. */
  supplier?: string;
  code: string;
  /** Name of the row; absent = «{Label} {code} · {width}». */
  name?: string;
  /** Russian kind of the price list: Портьеры / Плотные (BO) / Тюль (or the block kind itself). */
  kind: string;
  width_cm?: number | null;
  weight_gsm?: number | null;
  composition?: string | null;
  /** Purchase price of a roll / of a cut, EUR (null / absent = not given in the price list). */
  roll_buy: number | null;
  cut_buy: number | null;
  /** The section / collection of the price list. */
  group?: string;
  /** «Выведено»: the supplier no longer sells it (shown with a badge, never removed). */
  discontinued?: boolean;
  aliases?: string[];
  /** Width as printed when it is a range («300-350»), a note of the price list. */
  width_text?: string | null;
  note?: string | null;
  /** The reading of the price list is unsure: shown as «проверить цену», the price is not hidden. */
  uncertain?: boolean;
  /** The «roll» price of this row is a discount price of the list (Ridex 2025). */
  roll_is_discount?: boolean;
  /** The sell price typed by the owner for this row, EUR/m (a hand price: the supplier rule never overwrites it). */
  sell?: number | null;
};
export type SupplierSeedFile = {
  supplier: string;
  /** Name shown to people and in the row names: «Angelo», «Ridex». */
  label: string;
  /** The price list's edition: «2026-10-01». */
  version: string;
  /** Source of the prices (a note on the rows). */
  src: string;
  /** The supplier's sell rule at the first seeding: absent = «закупка × 3» (Angelo, Ridex); `{coef}` = «закупка × coef»; null = no rule yet
   * (the sell price is not set; the owner sets it with one button in the catalog, «Изменить» on the supplier's card). */
  rule?: { coef: number } | null;
  rows: SupplierSeedRow[];
};

/** Add a supplier price list: import its file and put it here. */
export const SUPPLIER_SEEDS: SupplierSeedFile[] = [angelo as SupplierSeedFile, ridex2026 as SupplierSeedFile, ridex2025 as SupplierSeedFile, iks as SupplierSeedFile, litena as SupplierSeedFile, homemv as SupplierSeedFile, dessi as SupplierSeedFile, fabriella as SupplierSeedFile, artdekor as SupplierSeedFile];

const BLOCK_KIND: Record<string, "curtain" | "blackout" | "tulle"> = { "портьеры": "curtain", "плотные (bo)": "blackout", "плотные": "blackout", "тюль": "tulle", curtain: "curtain", blackout: "blackout", tulle: "tulle" };
export const blockKindOf = (kind: string) => BLOCK_KIND[kind.trim().toLowerCase()] ?? "curtain";
const cents = (eur: number | null | undefined) => (typeof eur === "number" && Number.isFinite(eur) ? Math.round(eur * 100) : null);
const widthText = (cm: number) => String(Number((cm / 100).toFixed(2)));

export type SeedCatalogRow = { kind: "fabric"; code: string; name: string; unit: "m"; data: Record<string, unknown>; sort: number; supplier: string; sellCents?: number };

/** A file's rows as catalog rows (prices are filled in by the supplier's rule, see ./apply.ts). */
export function supplierRows(file: SupplierSeedFile): SeedCatalogRow[] {
  return file.rows.map((r, i) => {
    const supplier = r.supplier ?? file.supplier;
    const width = r.width_cm ?? null;
    const base = r.name ?? `${file.label} ${r.code}`;
    // the same name with another width is another row (the width is part of the name and of the code)
    const name = `${base}${width ? ` · ${width}` : ""}`;
    const bare = base.replace(new RegExp(`^${file.label}\\s+`, "i"), "");
    const code = `fabric:${supplier} ${r.code.toLowerCase()}${width ? ` ${width}` : ""}`;
    // «Angelo 2802» / «Ridex Aria» / «2802»: what a person says finds the row (smart/lookup matches a whole name or alias)
    const aliases = [...new Set([r.code, bare, base, `${file.label} ${r.code}`, ...(r.aliases ?? [])].map((a) => a.trim()).filter(Boolean))];
    const data: Record<string, unknown> = {
      blockKind: blockKindOf(r.kind), category: r.group ?? "", aliases, supplier, supplierRef: r.code, src: file.src, priceList: file.version,
      rollBuyCents: cents(r.roll_buy), cutBuyCents: cents(r.cut_buy),
      ...(width ? { rollWidth: Number(widthText(width)) } : {}),
      ...(r.weight_gsm ? { weightGsm: r.weight_gsm } : {}), ...(r.composition ? { composition: r.composition } : {}),
      ...(r.group ? { group: r.group } : {}), ...(r.discontinued ? { discontinued: true } : {}),
      ...(r.width_text ? { widthText: r.width_text } : {}), ...(r.roll_is_discount ? { rollIsDiscount: true } : {}),
      ...(typeof r.sell === "number" ? { priceManual: true, cutSellCents: cents(r.sell), rollSellCents: cents(r.sell) } : {}),
      ...(r.uncertain ? { priceCheck: true } : {}), ...(r.note ? { note: r.uncertain ? `проверить цену: ${r.note}` : r.note } : {}),
    };
    return { kind: "fabric", code, name, unit: "m", data, sort: 100 + i, supplier, ...(typeof r.sell === "number" ? { sellCents: cents(r.sell)! } : {}) };
  });
}
