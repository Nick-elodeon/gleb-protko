/**
 * Prices of the smart estimate: always from the catalog (the owner's price editor), by code. When the catalog lacks a code, the
 * host rules (EstimateRules: work prices of the kinds, tape, hook, montage, delivery zones) are used, then the shipped default
 * of SMART_CATALOG_SEED below. `SMART_CATALOG_SEED` is the list of catalog rows the builder should seed so that every price the
 * model writes is editable: sewing rates, hooks, montage, delivery zones, cornice profiles, brackets, cord, bends, connectors,
 * default lining and tape. Prices in cents with VAT (as every sheet), purchase (`cost`) ex VAT where known (Tkalns).
 */
import type { CatalogItem } from "../types";
import { ROMAN_HEIGHTS_FALLBACK, ROMAN_MATRIX_FALLBACK, ROMAN_WIDTHS_FALLBACK } from "./data";

type Seed = Omit<CatalogItem, "id"> & { sort?: number };
const s = (kind: CatalogItem["kind"], code: string, name: string, unit: string, price: number, cost: number | null, src: string): Seed => ({ kind, code, name, unit, price, cost, data: { smart: true, src } });

export const SMART_CATALOG_SEED: Seed[] = [
  // sewing «Darbs», € per running metre of stitching (roman: per m²) — B §6, C §4.1
  s("service", "work:tulle", "Darbs — tills", "m", 300, null, "3.0 × 210 lines (T(424)!I74)"),
  s("service", "work:peri", "Darbs — Peri tull", "m", 320, null, "3.2 × 159 lines (T(420)!I29)"),
  s("service", "work:dense", "Darbs — aizkari / BO", "m", 350, null, "3.5 × 129 lines (T(424)!I82)"),
  s("service", "work:deko", "Darbs — Deko BO", "m", 370, null, "3.7 × 111 lines (T(409)!I37)"),
  s("service", "work:velvet", "Darbs — samts (MV)", "m", 400, null, "4.0 × 39 lines (T(422)!I29)"),
  s("service", "work:draper", "Darbs — Draper", "m", 200, null, "2.0, 2024 only (T(220)!I28)"),
  s("service", "work:woal", "Darbs — roku kroka (Woal)", "m", 250, null, "2.5, 2024-25 (T(399)LV!I29)"),
  s("service", "work:roman", "Rom.žal.šūšana", "m²", 3000, null, "owner default 30 (27.5/28.5/35 also seen)"),
  s("service", "work:roman_tape", "Lenta — šūšana (romiešu, 2 šuves)", "m", 350, null, "owner 15.12 (№431): 3 / 3.50 / 4 €/m of seam, 3.50 default; T(301)!I39 «šūšana» =H38*2 × 3.5"),
  s("hardware", "hook", "Furnitūra (āķis)", "gab.", 6, 2, "0.06 × 911/944 lines; purchase 0.02 (F86)"),
  s("tape", "tape:default", "1:2", "m", 250, null, "standard tape 2.5"),
  s("fabric", "lining:default", "Odere BO", "m", 2500, null, "BO lining 25 × 22 lines"),
  // montage (Montāžas maksa) and delivery (D17) — owner rules, C §4.2–4.3
  s("service", "montage:rail_m", "Montāža — karnīzs, par metru", "m", 1600, null, "=H45*16, 232+ formulas"),
  s("service", "montage:existing_m", "Montāža — uz esošas karnīzes, par metru", "m", 600, null, "=D38*6, 35 groups"),
  s("service", "montage:blind", "Montāža — žalūzija", "gab.", 3000, null, "owner: 30 fixed"),
  s("service", "montage:blind_min", "Montāža — žalūzija, minimums", "gab.", 2500, null, "owner: minimum 25"),
  s("service", "delivery:riga", "Transports — Rīgas rajons", "gab.", 2000, null, "owner"),
  s("service", "delivery:near", "Transports — Mārupe, Pierīga, Jūrmala, Ikšķile", "gab.", 3000, null, "owner"),
  // cornice profiles, € per running metre (D §4.1); brackets per piece (D §4.2)
  s("rail", "rail:ks_white", "Sliede KS, balts", "m", 2000, null, "20 × 240 lines"),
  s("rail", "rail:ks_black", "Sliede KS, melns", "m", 2200, null, "22 × 62 (23.1 in 03–08.2026)"),
  s("rail", "rail:cabin", "Sliede Cabin #5001, melns", "m", 3010, 1242, "Tkalns 12.42 × 2.42"),
  s("rail", "rail:u", "Sliede U, balts", "m", 1300, null, "13 × 16 lines"),
  s("rail", "rail:alex", "Sliede Alex, balts", "m", 1200, null, "T(976)!I90"),
  s("rail", "rail:alex_gold", "Sliede Alex, zelts", "m", 1650, null, "T(82)!I45"),
  s("rail", "rail:crs20", "Sliede CRS 20 mm", "m", 2645, 1093, "Tkalns 10.93 × 2.42"),
  s("rail", "rail:crs28", "Sliede CRS 28 mm", "m", 3340, 1380, "Tkalns 13.80 × 2.42"),
  s("hardware", "bracket:ks_white", "Kronšteins 10 cm, balts", "gab.", 220, 90, "Kr10 0.90 × 2.42 (T(424)!I91)"),
  s("hardware", "bracket:ks_black", "Kronšteins 10 cm, melns", "gab.", 280, null, "2.8 × 10 lines"),
  s("hardware", "bracket:crs", "Kronšteins CRS 16 cm", "gab.", 4731, 1955, "Tkalns 19.55 × 2.42"),
  s("hardware", "runners:m", "Aukla, ar slīdposmiem", "m", 650, null, "6.5 × 50 lines"),
  s("hardware", "bend", "Liekums", "gab.", 1500, null, "15 × 23 lines"),
  s("hardware", "connector", "Savienojums", "gab.", 700, null, "T(417)!F93"),
];

/** What the host rules (EstimateRules) carry, structurally (any version of it fits). */
export type HostRules = {
  vatRate?: number;
  tkalnsMarkup?: number;
  hookPrice?: number; hookCost?: number; tapePrice?: number;
  kinds?: Partial<Record<string, { workPrice?: number }>>;
  montage?: { perMeter?: number; blinds?: number; blindsMin?: number };
  delivery?: { key: string; price: number | null }[];
  smart?: unknown;
  /** «Правила расчёта»: changed calculation methods (formulas/registry.ts FormulaSet). */
  formulas?: unknown;
};

const SEED = new Map(SMART_CATALOG_SEED.map((x) => [x.code, x]));

export type PriceBook = {
  /** Price (cents) of a code: catalog → host rules → shipped default; null = unknown. */
  price(code: string): number | null;
  cost(code: string): number | null;
  vatRate: number;
  tkalnsMarkup: number;
  /** Tkalns roman mechanism 4 mm purchase matrix (€ ex VAT): from the catalog `roman_mech`, else the shipped scan. */
  roman: { widths: number[]; heights: number[]; cells: number[][] };
};

function hostPrice(code: string, h: HostRules): number | null {
  const k = h.kinds;
  switch (code) {
    case "work:tulle": return k?.tulle?.workPrice ?? null;
    case "work:dense": return k?.blackout?.workPrice ?? k?.curtain?.workPrice ?? null;
    case "work:roman": return k?.roman?.workPrice ?? null;
    case "hook": return h.hookPrice ?? null;
    case "tape:default": return h.tapePrice ?? null;
    case "montage:rail_m": return h.montage?.perMeter ?? null;
    case "montage:blind": return h.montage?.blinds ?? null;
    case "montage:blind_min": return h.montage?.blindsMin ?? null;
    case "delivery:riga": case "delivery:near": return h.delivery?.find((z) => z.key === code.slice(9))?.price ?? null;
    default: return null;
  }
}

/** Height band label of the Tkalns scan («līdz 130 cm», «131-160») → upper bound, cm. */
const bandTop = (s: string) => { const n = (s.match(/\d+/g) ?? []).map(Number); return n.length ? Math.max(...n) : NaN; };

function romanFromCatalog(catalog: readonly CatalogItem[]): PriceBook["roman"] | null {
  const it = catalog.find((c) => c.kind === "roman_mech" && /4\s*mm/i.test(c.name)) ?? catalog.find((c) => c.kind === "roman_mech");
  const cells = Array.isArray(it?.data?.cells) ? (it!.data.cells as { height?: string; width?: number; cost?: number }[]) : null;
  if (!cells?.length) return null;
  const widths = [...new Set(cells.map((c) => Number(c.width)).filter(Number.isFinite))].sort((a, b) => a - b);
  const heights = [...new Set(cells.map((c) => bandTop(String(c.height ?? ""))).filter(Number.isFinite))].sort((a, b) => a - b);
  const m = heights.map((h) => widths.map((w) => { const c = cells.find((x) => Number(x.width) === w && bandTop(String(x.height ?? "")) === h); return typeof c?.cost === "number" ? c.cost / 100 : NaN; }));
  return m.every((r) => r.every(Number.isFinite)) ? { widths, heights, cells: m } : null;
}

export function priceBook(catalog: readonly CatalogItem[], host: HostRules = {}): PriceBook {
  const byCode = new Map<string, CatalogItem>();
  for (const c of catalog) if (!byCode.has(c.code)) byCode.set(c.code, c);
  return {
    price(code) {
      const c = byCode.get(code);
      if (c && c.price !== null) return c.price;
      return hostPrice(code, host) ?? SEED.get(code)?.price ?? null;
    },
    cost(code) {
      const c = byCode.get(code);
      if (c && c.cost !== null) return c.cost;
      if (code === "hook" && host.hookCost !== undefined) return host.hookCost;
      return SEED.get(code)?.cost ?? null;
    },
    vatRate: host.vatRate ?? 21,
    tkalnsMarkup: host.tkalnsMarkup ?? 2.42,
    roman: romanFromCatalog(catalog) ?? { widths: ROMAN_WIDTHS_FALLBACK, heights: ROMAN_HEIGHTS_FALLBACK, cells: ROMAN_MATRIX_FALLBACK },
  };
}
