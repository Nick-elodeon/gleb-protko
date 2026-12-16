/**
 * «Умная смета» (smart): what a person says per window → the lines Gleb writes in Tame.xlsx, with the same numbers.
 * Pure data types (no DB). Money: integer cents (VAT 21 % inside, as in every sheet). Sizes: metres.
 * The model and every rule with its evidence: office/smety/F-model.md.
 */
import type { PositionInput, SupplierLink } from "../types";
import type { Fx } from "../formula";

/** Role of a curtain fabric: decides allowance, sewing passes and defaults. «velvet» is cut in drops (roll 1.40 m). */
export type CurtainRole = "tulle" | "curtain" | "blackout" | "velvet";
export type BlindType = "koka" | "plise" | "kasete" | "rullo" | "alu" | "zebra" | "vert" | "other";

/** One opening (window) of a position: «Loga platums» = cornice / curtain width, «Loga augstums» = finished height. */
export type Opening = { width: number; height: number };

export type CurtainItem = {
  type: "curtain";
  /** Omitted → from the fabric family (Yildiz → tulle, Blek → blackout, MV → velvet), else «curtain». */
  role?: CurtainRole;
  fabric: string;
  /** Gathering ratio of the tape «1:k». */
  ratio?: number;
  /** 1 = one panel to one side, 2 = a pair. */
  panels?: 1 | 2;
  /** Indices into position.openings this curtain covers (several windows → one fabric line). Default: all. */
  openings?: number[];
  /** Force the cut: «width» = railroaded (roll height covers the curtain), «height» = drops sewn together. */
  cut?: "width" | "height";
  /** Number of drops in «height» cut (default: from width × ratio / roll width). */
  drops?: number;
  /** Lining fabric name (Odere); true = default blackout lining. Sewing ×2. */
  lining?: string | boolean;
  /** Sewing horizontal passes run over the tape metres (default; 109 of 118 lines in Nov 2026) or the fabric metres (older sheets). */
  workFrom?: "tape" | "fabric";
  /** Fabric (roll) width as said («тюль шириной 330 см», «рулон 280»), m: the drop width when cut by height and the turning test. */
  rollWidth?: number;
  /** Horizontal seams as said («горизонтальных швов — 5»): wins over every default. */
  passes?: number;
  /** Bottom double hem depth as said («двойной подгиб 10 см»), m: 3 more horizontal seams and 2 × hem more fabric per drop. */
  hem?: number;
  /**
   * A patterned fabric («с рисунком», «раппорт», «ar rakstu»; owner 16.12): it has a repeat → +0.50 m ONCE to the metres of this
   * fabric line (registry slot «fabric.repeat»). Omitted → the fabric family's `patterned`; false — said plain, wins over the family.
   */
  patterned?: boolean;
  /** Hand overrides. */
  price?: number; discountPct?: number; workPrice?: number; tape?: string; tapePrice?: number; fabricQty?: number;
  /**
   * «Комбинированная штора» (owner 16.12, смета №439): the main fabric on top, a band of another fabric at the bottom (Magic Velvet,
   * turned up behind to the join, against the nap). Present → the main fabric is a wide roll cut BY HEIGHTS down to the join.
   */
  bottom?: CurtainBottom;
  /** Decorative tape (fringe / tassels, «Dekoratīvā lente») sewn on the curtain — on the join of a combined curtain. */
  trim?: CurtainTrim;
};

/** The bottom band of a combined curtain: its fabric and where the main fabric ends (the join, from the top) or the band's height. */
export type CurtainBottom = {
  /** The second fabric as said («MV 2213», «Magic Velvet»); "" — not named: asked, never guessed. */
  fabric: string;
  /** Height from the top where the main fabric ends, m («до 2,10 основная»). */
  join?: number;
  /** Height of the bottom band, m (join = height − band) when the join itself is not said. */
  band?: number;
  /** Price per metre, cents, as said; absent → the catalog's. */
  price?: number;
  discountPct?: number;
};

/** «Dekoratīvā lente» of a curtain: its name / code as said and its price per metre (cents) as said; absent → the catalog item of that name. */
export type CurtainTrim = { name?: string; price?: number };

export type RomanItem = {
  type: "roman";
  fabric: string;
  openings?: number[];
  lining?: string | boolean;
  /** Mechanism «Paceļamā sistēma» (default true). */
  mechanism?: boolean;
  /** Ball chain colour surcharge (Tkalns: antique/gold +4.03, black +5.75 ex VAT). */
  chain?: "gold" | "black" | null;
  price?: number; discountPct?: number; sewingRate?: number; mechanismPrice?: number;
  /** One window split into N roman blinds side by side (each: its fabric piece, sewing, mechanism, montage; width W / N). Default 1. */
  blinds?: number;
  /** Roll width of the fabric, m, as said («ширина ткани 1.4»); else the catalog's / family's (MV 1.40), else wide. */
  rollWidth?: number;
  /** Decorative tape sewn on (owner 10.12): where it runs, its price per metre and its name / code / where it is, as said. */
  tape?: RomanTape;
  /** «Без ленты» chosen on the «Лента по краям?» question: no tape and no question. */
  noTape?: boolean;
};

/**
 * «Пришив декоративной ленты» on a roman blind (owner 10.12, 15.12 №431). Placement per blind: `sides3` — both sides and the bottom
 * («П», 2H + W, the default), perimeter 2×(W+H), vertical 2×H, bottom W. Every tape strip has `seams` seams (default 2), so the
 * sewing metres are seams × tape metres: 3 sides → «(H × 4) + (W × 2)» as the owner writes it. The tape material (2H + W up to 0.1)
 * is a line only when the tape is named or priced. `price` — material cents per metre as said; absent → the catalog item matching
 * `name`. `workPrice` — sewing cents per metre (absent → catalog `work:roman_tape` 3.50; 0 → no sewing; null → «другая», the
 * owner types it). `guessed` — placement not said.
 */
export type RomanTape = { placement: "sides3" | "perimeter" | "vertical" | "bottom"; price?: number; name?: string; workPrice?: number | null; seams?: number; guessed?: boolean };

export type BlindItem = {
  type: "blind";
  blind: BlindType;
  /** «Veids»: series / code / colour as said («13NS, 25mm», «Sona Bo graphite»). */
  veids?: string;
  openings?: number[];
  /** Pieces (default: one per covered opening). */
  qty?: number;
  /** Price per piece, cents. Without it the line gets a €/m² hint and is marked «needs price». */
  price?: number;
  discountPct?: number;
  /** Linked in the editor («Цена от поставщика»): the line takes the supplier's sell price (`price` holds it) and carries the link. */
  supplier?: SupplierLink;
  /**
   * The fabric / colour the description named for this blind («simple charcoal»), as said ("" = none named). Present → the blind is
   * looked up in the supplier catalogs (src/lib/suppliers/blinds.ts) and priced there; absent → a blind typed by hand.
   */
  fabric?: string;
  /** The system the person chose on the question: «<supplier>:<product key>». */
  system?: string;
  /** The system as the description named it («Vegas PV2»): its words pick the product. */
  systemSaid?: string;
  /** What the catalog lookup found: the questions to ask (colour, system, nothing found, no price). */
  match?: BlindAsk;
};

/** The catalog lookup of a blind said in words, kept with the item so the fill asks about it and a chip choice can re-run it. */
export type BlindAsk = {
  status: "ok" | "no_fabric" | "not_found" | "no_products" | "no_price" | "not_allowed" | "no_size";
  query: string;
  /** Colours matching the words, closest first (the first one taken). */
  colours?: { id: string; text: string }[];
  /** Systems that make that colour: value «<supplier>:<key>», label «ZALUZI.LV Vegas · PV1» (the first one taken). */
  systems?: { value: string; label: string }[];
  /** What was taken, for the question texts: «ZALUZI.LV Vegas · PV1, SIMPLE 162 charcoal». */
  taken?: string;
};

export type CorniceItem = {
  type: "cornice";
  /** Profile key or text: «KS balts», «KS melns», «Cabin», «U», «Alex», «Alex zelts», «CRS 20», «CRS 28». */
  profile: string;
  /** Rails in the cornice: 2 = tulle + curtain (default when the position has both), 1 = one. */
  rows?: 1 | 2;
  openings?: number[];
  /** Cornice length, m (default: Σ widths of the covered openings). */
  length?: number;
  /** Brackets: false = none (ceiling mount); qty/veids/price override. */
  brackets?: false | { qty?: number; veids?: string; price?: number };
  /** Cord with runners «Aukla, ar slīdposmiem» (6.5 €/m of rail). */
  runners?: boolean;
  bends?: number; connectors?: number;
  price?: number; discountPct?: number;
};

export type ExtraItem = { type: "extra"; name: string; veids?: string; qty: number; unit?: string; price: number; discountPct?: number };

export type SmartItem = CurtainItem | RomanItem | BlindItem | CorniceItem | ExtraItem;

export type SmartPosition = {
  /** Room: «Virtuve», «Guļamistaba»… */
  title?: string;
  /** Facts the description stated that no item could take (guard: each becomes a question, never silently dropped). */
  unread?: string[];
  /** «Logu skaits»: identical windows; quantities are for ONE window and the position total is × windows. */
  windows?: number;
  /** false = Logu skaits is only a count for the client (quantities already cover all windows) — as in 233 sheet blocks. */
  multiply?: boolean;
  openings: Opening[];
  items: SmartItem[];
  montage?: {
    /** Fixed price, cents (overrides everything). */
    price?: number;
    /** Extra fixed euros on top of «rail m × 16» (sheet: +25/+30/+50/+60/+75/+90 for lifting, hard access…). */
    addEur?: number;
    /** Curtains hung on an existing cornice: 6 €/m of width (`=D38*6`). */
    existingCornice?: boolean;
    /** Montage per blind / roman blind, € (default 30, owner minimum 25). */
    perBlindEur?: number;
  };
};

export type DeliveryInput = {
  /** «Юрмала», «Mārupe», «Rīga»… → zone. */
  place?: string;
  zone?: "riga" | "near" | "manual" | "none";
  /** Manual price, cents. */
  price?: number;
};

export type SmartInput = {
  positions: SmartPosition[];
  /** Montage at all («Ar montāžu» / «Bez montāžas»). Default true. */
  montage?: boolean;
  delivery?: DeliveryInput;
  /** Discount on the whole order, % (old template «Tāme 1 (ar atlaide)» J13). */
  orderDiscountPct?: number;
};

export type LineKind =
  | "fabric" | "work" | "tape" | "hooks" | "lining"
  | "roman_fabric" | "roman_work" | "mechanism" | "deco_tape" | "deco_work"
  | "blind" | "rail" | "bracket" | "runners" | "bend" | "connector" | "extra"
  | "montage" | "delivery"
  /** Combined curtain (№439): the bottom band fabric «Audums (apakša)» and the decorative tape «Dekoratīvā lente». */
  | "bottom" | "trim";

export type SmartLine = {
  kind: LineKind;
  /** «Nosaukums» as in the sheet: Audums / Darbs / Lenta / Furnitūra / Sliedes / Kronšteini / Paceļamā sistēma … */
  name: string;
  /** «Veids»: fabric code, tape «1:2», «KS, balts», «0.93X1.55»… */
  veids: string;
  qty: number;
  unit: string;
  /** Price per unit, cents (VAT inside). */
  price: number;
  discountPct: number;
  /** qty × price × (1 − discount), cents. */
  sum: number;
  /** Short Russian explanation of the number. */
  why: string;
  /** The value is a guess the person must confirm («price» = no price known, «choice» = default of a human choice). */
  needs?: "price" | "choice";
  /** Index of the input item the line comes from (−1 = position level). */
  item: number;
  /** The quantity's formula with its numbers (montage / delivery: the price in euros) — shown in the editor like a spreadsheet. */
  fx?: Fx;
  /** A blind priced from a supplier: the link goes to the editor line. */
  supplier?: SupplierLink;
  /** The block slot this line fills when its kind alone does not say it (roman tape sewing → «Lenta»). */
  slot?: "fabric" | "work" | "tape" | "hooks";
};

/** A default the model took for a human choice, with the question the UI should ask. */
export type Assumption = {
  key: string;
  position?: number;
  item?: number;
  text: string;
  /** Options to offer as chips (value → label). */
  options?: { value: string; label: string }[];
};

export type SmartPositionResult = {
  title: string;
  windows: number;
  multiply: boolean;
  lines: SmartLine[];
  montage: SmartLine | null;
  /** Σ lines + montage, cents (one window). */
  subtotal: number;
  /** subtotal × windows (when multiply). */
  total: number;
};

export type CostRow = { name: string; qty: number; unitCost: number | null; sum: number | null; why: string };

export type SmartResult = {
  positions: SmartPositionResult[];
  /** Order-level extra lines (none today; kept for the sheet's free rows). */
  extras: SmartLine[];
  montage: { total: number };
  delivery: SmartLine | null;
  totals: { positions: number; delivery: number; gross: number; orderDiscountPct: number; orderDiscount: number; total: number; vat: number; net: number };
  assumptions: Assumption[];
  /** Internal «Pašizmaksas aprēķins»: known purchase prices only (hooks 0.02, Tkalns items ÷ 2.42); never in the client PDF. */
  cost: { rows: CostRow[]; known: number; unknownRows: number };
  /** The same estimate as editor positions (builder's document model): explicit qty / price so calcEstimate reproduces the sums. */
  doc: { positions: PositionInput[]; why: Record<string, string> };
};
