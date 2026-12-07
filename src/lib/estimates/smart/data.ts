/**
 * Numbers of the smart estimate model, each with its source (office/smety: B = technologist, C = prices, D = blinds/cornices,
 * A = sheet formulas; counts are lines/cells of the 299 real sheets of Tame.xlsx). Sell prices are VAT-inclusive cents.
 * Everything here is a default: the person can override any line, and the stored rules may replace these tables later.
 */
import type { BlindType, CurtainRole } from "./types";

export const VAT_RATE = 21;
/** Hooks per running metre of cornice: `=D38*15` (572 lines; P3 = 15 «кол-во крючков»). */
export const HOOKS_PER_M = 15;
/** Hook 0.06 € (911/944 lines; owner: fixed), purchase 0.02 (F86 of every sheet). */
export const HOOK_PRICE = 6;
export const HOOK_COST = 2;
/** Tape = fabric + 0.1 m per piece (`=H73+0.1`, 508/601 width-cut lines). */
export const TAPE_EXTRA_PER_PIECE = 0.1;
/** Width cut: fabric = ceil to 0.1 m of (Σwidth × ratio + allowance × windows). Tulle 0.18 (333/408 exact), heavy 0.26. */
export const ALLOWANCE = { tulle: 0.18, heavy: 0.26 } as const;
/** Height cut: fabric = (height + drop allowance) × drops (velvet 55/57, Deko 72/91, Blek 10/10 = 0.2). */
export const DROP_ALLOWANCE = 0.2;
export const DROP_TOLERANCE = 0.2;
/** Roman blind fabric: ceil to 0.05 m of (width + 0.33 per blind): 74/134 exact vs 46 for a plain +0.35 (typed 0.32–0.39 = rounding). */
export const ROMAN_ALLOWANCE = 0.33;
/** Roman sewing «Rom.žal.šūšana», €/m²: 30 (owner default; 27.5 / 28.5 / 35 also seen, no clean driver). */
export const ROMAN_SEWING = 3000;
/** Tkalns purchase (ex VAT) → sell: × 1.21 × 2.00 = × 2.42 (15 verified pairs, D §3). */
export const TKALNS_SELL = 2.42;
/** Montage: rail metres × 16 € (`=H45*16`, 232 + 21 + … formulas); existing cornice 6 €/m of width (`=D38*6`); blinds 30 € each, minimum 25 (owner). */
export const MONTAGE = { perRailM: 1600, existingPerM: 600, perBlind: 3000, perBlindMin: 2500 } as const;
/** Cord with runners «Aukla, ar slīdposmiem» 6.5 €/m (35 + 15 lines). Bend «Liekums» 15 €. Connector 7 €. */
export const RUNNERS_PER_M = 650;
export const BEND_PRICE = 1500;
export const CONNECTOR_PRICE = 700;
/** Delivery (owner): Rīga district 20 €, Mārupe / Pierīga / Jūrmala / Ikšķile 30 €, other — by hand. */
export const DELIVERY = { riga: 2000, near: 3000 } as const;
/** Place names of the zones (Latin and Cyrillic stems, diacritics removed): places.json. */
export { default as PLACES } from "./places.json";

export type Family = {
  key: string;
  /** Matched against the fabric name, lower case, diacritics removed. */
  re: RegExp;
  role: CurtainRole;
  /** Tallest finished height cut «по ширине» (railroaded: the roll height covers the curtain); undefined = never (MV velvet 1.40 m). */
  maxH?: number;
  /** Width of one drop when cut by height (velvet 1.40, wide fabrics 2.8–3.1). */
  dropWidth: number;
  price: number | null;
  /** Steady line discount, % (Peri Tull 185/194 and Deko BO 181/181 lines at 50 %). */
  discountPct?: number;
  workPrice: number;
  tape?: { label: string; price: number };
  passes?: number;
  ratio?: number;
  dropAllowance?: number;
  /** Width-cut allowance per window, m (default tulle 0.18 / heavy 0.26; Draper 0.7). */
  allowance?: number;
  /** Height cut: round the metres up to 0.1. Default false: (H + 0.2) × n as is (MV 55/57, Deko: 53 raw vs 28 hand-rounded with +0.21…0.24). */
  ceilDrops?: boolean;
  /** H range where both cuts are seen and a person decides. */
  ambiguous?: [number, number];
};

/**
 * Fabric families (B §1–§6, C §2). First match wins. `maxH` = the tallest finished curtain still cut «по ширине» (the roll
 * height covers the curtain); taller → drops sewn together. Thresholds from the data: tallest width-cut / lowest height-cut H
 * per family (Peri 3.54 / —, Yildiz 3.095 / —, Blek 2.90 / 2.96, Deko 3.05 / 2.97, Dessi 3.15 / 3.23, Gerster 3.03 / 3.33,
 * Angelo 2.76 / 2.83, Elara 2.80 / 3.05, IKS 3.09 / 2.92, Draper 3.52 / 3.38; MV never width-cut).
 */
export const FAMILIES: Family[] = [
  { key: "peri", re: /^peri/, role: "tulle", maxH: 3.6, dropWidth: 3.0, price: 1500, discountPct: 50, workPrice: 320, tape: { label: "1:2, 7cm", price: 210 } },
  { key: "yildiz", re: /^yildiz/, role: "tulle", maxH: 3.1, dropWidth: 3.1, price: 1600, workPrice: 300 },
  { key: "vual", re: /^(keep )?vual/, role: "tulle", maxH: 3.1, dropWidth: 3.0, price: 1000, workPrice: 300 },
  { key: "sade", re: /^sade/, role: "tulle", maxH: 3.1, dropWidth: 3.0, price: 1800, workPrice: 300 },
  { key: "goksu", re: /^goksu/, role: "tulle", maxH: 3.1, dropWidth: 3.0, price: 1200, workPrice: 300 },
  { key: "woal", re: /^woal/, role: "tulle", maxH: 3.15, dropWidth: 3.0, price: 3800, workPrice: 250, tape: { label: "15cm", price: 500 }, passes: 8, ratio: 2.5 },
  { key: "gerster", re: /^gerster/, role: "tulle", maxH: 3.15, dropWidth: 3.0, price: 3200, workPrice: 300 },
  { key: "dessi", re: /^(dessi|hermes)/, role: "tulle", maxH: 3.15, dropWidth: 3.0, price: null, workPrice: 300 },
  { key: "keep", re: /^keep/, role: "tulle", maxH: 3.12, dropWidth: 3.0, price: null, workPrice: 300, ambiguous: [3.05, 3.12] },
  { key: "blek", re: /^blek/, role: "blackout", maxH: 2.9, dropWidth: 2.95, price: 5200, workPrice: 350 },
  { key: "deko", re: /^deko/, role: "blackout", maxH: 2.96, dropWidth: 3.0, price: 3800, discountPct: 50, workPrice: 370, tape: { label: "Elīza", price: 420 }, ambiguous: [2.9, 3.05] },
  { key: "mv", re: /^(mv|magic vel)/, role: "velvet", dropWidth: 1.4, price: 2400, workPrice: 400, ceilDrops: false },
  { key: "velvet", re: /^(margo.*vel|.*velvet)/, role: "velvet", maxH: 2.5, dropWidth: 2.8, price: null, workPrice: 400 },
  { key: "luxe", re: /^luxe vel/, role: "velvet", maxH: 2.8, dropWidth: 2.8, price: 6400, workPrice: 400 },
  { key: "draper", re: /^draper/, role: "curtain", maxH: 3.35, dropWidth: 3.1, price: 3900, workPrice: 200, tape: { label: "1:2", price: 180 }, passes: 5, dropAllowance: 0.3, allowance: 0.7 },
  { key: "angelo", re: /^(elara|angelo)/, role: "blackout", maxH: 2.8, dropWidth: 2.8, price: null, workPrice: 350 },
  { key: "iks", re: /^(iks|10[2-5]\d\b)/, role: "curtain", maxH: 3.09, dropWidth: 2.8, price: null, workPrice: 350, ambiguous: [2.9, 3.1] },
  { key: "client", re: /^klienta/, role: "curtain", maxH: 2.95, dropWidth: 2.8, price: 0, workPrice: 350 },
];
/** Defaults by role when no family matches (B §6 prices; work 3.0 tulle / 3.5 heavy / 4.0 velvet; today's rolls 280–320 cm). */
export const ROLE_DEFAULT: Record<CurtainRole, Family> = {
  tulle: { key: "tulle", re: /$^/, role: "tulle", maxH: 3.1, dropWidth: 3.0, price: null, workPrice: 300 },
  curtain: { key: "curtain", re: /$^/, role: "curtain", maxH: 2.95, dropWidth: 2.8, price: null, workPrice: 350, ambiguous: [2.7, 3.05] },
  blackout: { key: "blackout", re: /$^/, role: "blackout", maxH: 2.95, dropWidth: 2.8, price: null, workPrice: 350, ambiguous: [2.7, 3.05] },
  velvet: { key: "velvet", re: /$^/, role: "velvet", dropWidth: 1.4, price: 2400, workPrice: 400, ceilDrops: false },
};
/** Ratio when not said: tulle 1:2 (361 lines), Blek 1:2 (31 vs 16), velvet 1:2, other dense 1:1.5 (53 vs 43). */
export const ROLE_RATIO: Record<CurtainRole, number> = { tulle: 2, curtain: 1.5, blackout: 2, velvet: 2 };
/** Panels when not said: tulle one panel (202 vs 146 width-cut lines), dense a pair (63 vs 8, Blek 36 vs 3). */
export const ROLE_PANELS: Record<CurtainRole, 1 | 2> = { tulle: 1, curtain: 2, blackout: 2, velvet: 2 };
/** Horizontal sewing passes per piece: tulle 2 (345), dense / velvet 3 (336). */
export const ROLE_PASSES: Record<CurtainRole, number> = { tulle: 2, curtain: 3, blackout: 3, velvet: 3 };
export const TAPE_PRICE = 250;
/** Lining («Odere»): BO lining 25 €/m (22 lines); sewing ×2 (`=((…))*2`). */
export const LINING_PRICE = 2500;

export type Profile = { key: string; re: RegExp; veids: string; price: number; cost: number | null; bracket: { veids: string; price: number } | null };
/** Cornice profiles, € per running metre (D §4.1): KS white 20 (240), KS black 22 (62; 23.1 in the +5 % period), Cabin 30.1, U 13, Alex 12 / 16.5, CRS 26.45 / 33.4 (Tkalns × 2.42). */
export const PROFILES: Profile[] = [
  { key: "ks_black", re: /ks.*(melns|melna|black|черн|чёрн)|(melns|черн|чёрн).*ks/, veids: "KS, melns", price: 2200, cost: null, bracket: { veids: "10cm, melni", price: 280 } },
  { key: "ks_white", re: /ks|forest|станд/, veids: "KS, balts", price: 2000, cost: null, bracket: { veids: "10cm, balts", price: 220 } },
  { key: "cabin", re: /cabin/, veids: "Cabin, melns", price: 3010, cost: 1242, bracket: null },
  { key: "u", re: /^u\b|u[ -]?profil/, veids: "U, balts", price: 1300, cost: null, bracket: { veids: "10cm, balts", price: 220 } },
  { key: "alex_gold", re: /alex.*(zelt|gold|золот)/, veids: "Alex, zelts", price: 1650, cost: null, bracket: { veids: "10cm", price: 220 } },
  { key: "alex", re: /alex/, veids: "Alex, balts", price: 1200, cost: null, bracket: { veids: "10cm, balts", price: 220 } },
  { key: "crs28", re: /crs.*28/, veids: "CRS, 28mm", price: 3340, cost: 1380, bracket: { veids: "16cm, CRS", price: 4731 } },
  { key: "crs20", re: /crs/, veids: "CRS, 20mm", price: 2645, cost: 1093, bracket: { veids: "16cm, CRS", price: 4731 } },
];

/** Blinds: price per piece from the supplier grid (not in the data) → €/m² hints with a minimum (D §1.3, empirical ±15–20 %). */
export const BLINDS: Record<BlindType, { name: string; perM2: [number, number][]; min: number }> = {
  koka: { name: "Koka žalūzija", perM2: [[0.8, 193], [1.5, 148], [3, 133], [Infinity, 115]], min: 84 },
  plise: { name: "Plisētas žalūzijas", perM2: [[0.8, 147], [1.5, 89], [Infinity, 69]], min: 59 },
  kasete: { name: "Kasešu žalūzija", perM2: [[0.8, 122], [1.5, 52], [Infinity, 51]], min: 50 },
  rullo: { name: "Rullo žalūzija", perM2: [[1.5, 108], [3, 63], [Infinity, 81]], min: 93 },
  alu: { name: "Alumīnija žalūzija", perM2: [[Infinity, 65]], min: 64 },
  zebra: { name: "D/N žalūzija", perM2: [[Infinity, 75]], min: 62 },
  vert: { name: "Vertikālā žalūzija", perM2: [[Infinity, 60]], min: 60 },
  other: { name: "Žalūzija", perM2: [[Infinity, 100]], min: 50 },
};

/**
 * Tkalns roman mechanism «Romiešu paceļamā sistēma ar slēgto kaseti, ar baltām ribām 4 mm», € ex VAT (2022), rows = height bands
 * (≤130, 131–160 … 311–340 cm), columns = widths 80…300 cm. Sell = ceil(cell × 2.42) (85/134 exact, D §2.1).
 */
export const ROMAN_WIDTHS = [80, 90, 100, 110, 120, 130, 140, 150, 160, 180, 200, 220, 240, 260, 280, 300];
export const ROMAN_HEIGHTS = [130, 160, 190, 220, 250, 280, 310, 340];
export const ROMAN_MATRIX: number[][] = [
  [21.99, 22.99, 27.29, 28.34, 29.91, 30.97, 32.04, 36.23, 37.25, 39.95, 45.21, 47.23, 49.42, 52.01, 54.61, 59.89],
  [22.43, 23.46, 27.74, 28.87, 30.44, 31.55, 32.63, 36.85, 37.93, 40.66, 46.0, 48.12, 50.32, 52.98, 55.66, 61.0],
  [22.83, 23.9, 28.21, 29.37, 31.02, 32.1, 33.22, 37.46, 38.58, 41.37, 46.81, 48.97, 51.22, 53.93, 56.71, 62.1],
  [23.25, 26.3, 28.68, 29.89, 31.55, 32.65, 33.79, 38.07, 39.25, 42.08, 47.62, 49.83, 52.1, 54.9, 57.77, 63.23],
  [23.69, 26.8, 29.15, 30.42, 32.07, 33.24, 34.39, 38.69, 39.91, 42.79, 48.42, 50.67, 53.03, 55.89, 58.81, 64.33],
  [24.12, 27.27, 29.62, 30.92, 32.63, 33.83, 34.98, 39.27, 40.56, 43.53, 49.22, 51.51, 53.92, 56.85, 59.85, 65.46],
  [24.55, 27.78, 30.11, 31.44, 33.18, 34.43, 35.57, 39.91, 41.22, 44.24, 49.99, 52.37, 54.76, 57.81, 60.89, 66.56],
  [24.96, 28.27, 30.56, 31.95, 33.73, 35.02, 36.17, 40.53, 41.92, 44.97, 50.81, 53.21, 55.61, 58.77, 61.94, 67.67],
];
/** Ball chain surcharge, € ex VAT (Tkalns footnote). */
export const ROMAN_CHAIN = { gold: 4.03, black: 5.75 } as const;
