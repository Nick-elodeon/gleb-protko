/**
 * «Расчёт смет» HomeStory: the editable estimate document (stored as jsonb in `estimates.doc`) and the rules/catalog the
 * calculator reads. Money is integer cents everywhere (src/lib/money.ts); sizes are metres; quantities may be fractional.
 * `null` in a quantity or price means «automatic» (the calculator fills it from the rules / catalog); a number is a hand override.
 *
 * The block order follows the empty sheet «Tāme» of Tame.xlsx: header (SIA requisites, Nr., date, client, order no., date,
 * early execution) → «Pasūtījuma parametri» summary → «Detalizēti parametri» (one or more window/room positions with curtain
 * blocks Audums / Darbs / Lenta / Furnitūra) → «Papildus pakalpojumi» → montāža → transports → piezīmes → delivery/montage
 * choice → signatures and prepayment schedule → «Pašizmaksas aprēķins» (internal only).
 */
import { z } from "zod";
import { SmartRules } from "./smart/rules";

export const BLOCK_KINDS = ["tulle", "curtain", "blackout", "roman", "other"] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];
export const LINE_KEYS = ["fabric", "work", "tape", "hooks"] as const;
export type LineKey = (typeof LINE_KEYS)[number];
export const MONTAGE_KINDS = ["curtain", "blinds", "none"] as const;
export type MontageKind = (typeof MONTAGE_KINDS)[number];
export const AUTO_BASES = ["cornice", "width", "height", "area"] as const;
export const ESTIMATE_STATUSES = ["draft", "ready", "sent", "accepted", "archived"] as const;
export type EstimateStatus = (typeof ESTIMATE_STATUSES)[number];
export const ESTIMATE_LANGS = ["lv", "ru", "en"] as const;
export type EstimateLang = (typeof ESTIMATE_LANGS)[number];

const qty = z.number().min(0).max(100_000).nullable();
/** A cell formula (src/lib/estimates/formula.ts): template, numbers, where each coefficient comes from. */
export const FxSchema = z.object({ t: z.string().max(200), v: z.record(z.string(), z.number()), k: z.record(z.string(), z.string().max(80)).optional(), unit: z.literal("eur").optional(),
  /** The suggested numbers before a coefficient was edited in the editor (↺ puts them back). */
  o: z.record(z.string(), z.number()).optional() });
const cents = z.number().int().min(0).max(1_000_000_000);
const pct = z.number().min(0).max(100);
const str = (n: number) => z.string().max(n);

export const LineInput = z.object({
  /** «Veids»: fabric code / tape type / free text. */
  name: str(160).default(""),
  qty: qty.default(null),
  price: cents.nullable().default(null),
  /** Per-line discount, % (column J «Atlaide»). null = automatic: the fabric's steady discount from the catalog (Peri Tull, Deko BO 50 %). */
  discount: pct.nullable().default(null),
  /** Purchase price per unit (internal cost section); null = from the catalog / rules. */
  cost: cents.nullable().default(null),
  /**
   * Price snapshot taken by the server when the line was saved with automatic values (`name` = the «Veids» it was taken for).
   * The calculator prefers it over the live catalog while the name is unchanged: editing the price screen never changes a
   * saved estimate; «Обновить цены из прайса» drops the snapshots.
   */
  snap: z.object({ name: str(160), price: cents, cost: cents.nullable(), discount: pct }).nullable().default(null),
  /** «Почему так»: the smart fill's explanation of the number (shown as a tooltip); dropped when the person retypes it. */
  why: str(400).nullable().default(null),
  /** The smart fill had no price for it: highlighted until a price is typed. */
  needs: z.enum(["price", "choice"]).nullable().default(null),
  /** What the smart fill suggested (name, qty, price, discount): a cell that differs is a hand override, kept on refill; ↺ returns to it. `k` = the smart line's kind: a row whose meaning changed (sewing → material) carries no hand values over. */
  sv: z.object({ name: str(160), qty: z.number(), price: cents, discount: pct, k: str(40).optional(),
    /** The smart item the block came from (index into `smart.input.items`) and the block kind it was suggested as (on the fabric line). */
    i: z.number().int().min(0).max(200).optional(), bk: z.enum(BLOCK_KINDS).optional() }).nullable().default(null),
  /** The automatic formula of the quantity (shown like a spreadsheet; never printed). */
  fx: FxSchema.nullable().default(null),
  /** A formula typed by hand for the quantity («2.4 × 2 + 0.3»): a hand override that survives refill. */
  qf: str(300).nullable().default(null),
});
export type LineInput = z.infer<typeof LineInput>;

export const BlockInput = z.object({
  id: str(40),
  kind: z.enum(BLOCK_KINDS).default("curtain"),
  /** Gathering ratio (tape 1:2 → 2). null = the kind's default. */
  fold: z.number().min(0.5).max(6).nullable().default(null),
  lines: z.object({ fabric: LineInput, work: LineInput, tape: LineInput, hooks: LineInput }),
});
export type BlockInput = z.infer<typeof BlockInput>;

/**
 * A blind priced from a supplier (src/lib/suppliers): which product, what was chosen, the size asked, the purchase price and where
 * it came from (live / cache / snapshot, with its time). `fx` — the sell price formula in euros («61.78 × 1.21 × 2»); the price
 * cell of the line shows it like every other formula. `purchase` is a cost: stripped for roles without the cost right.
 */
export const SupplierLink = z.object({
  supplier: z.enum(["zaluzi", "dextera", "anwis"]),
  product: str(120),
  /** «Рольшторы · Mini · …» / «Roller blinds day-night · DN 32». */
  title: str(240).default(""),
  /** field / select id → chosen option id (dborders valueId, Dextera attribute value id). */
  choices: z.record(z.string().max(40), z.string().max(80)).default({}),
  /** What was chosen, short («50-0001; Управление справа»). */
  choiceText: str(300).default(""),
  /** Size asked, metres. */
  w: z.number().min(0).max(20),
  h: z.number().min(0).max(20),
  purchase: cents.nullable().default(null),
  list: cents.nullable().optional(),
  /** «pricelist» — ANWIS: its published price list (`edition`, `at` = the date it applies from). */
  source: z.enum(["live", "cache", "snapshot", "pricelist"]),
  /** ISO time of the price. */
  at: str(40),
  edition: str(20).optional(),
  /** The supplier does not make this size. */
  notAllowed: z.boolean().optional(),
  fx: FxSchema.nullable().default(null),
});
export type SupplierLink = z.infer<typeof SupplierLink>;

export const ExtraInput = z.object({
  id: str(40),
  name: str(160).default(""),
  variant: str(160).default(""),
  qty: qty.default(null),
  unit: str(16).default("gab."),
  price: cents.default(0),
  discount: pct.default(0),
  /** Automatic quantity: base size × k + add (e.g. rails = cornice × 2). Used only when qty is null. */
  auto: z.object({ base: z.enum(AUTO_BASES), k: z.number().min(0).max(100), add: z.number().min(-100).max(100).default(0) }).nullable().default(null),
  /** A rail / cornice («Sliedes» in the cost section; montage per metre counts its metres). */
  rail: z.boolean().default(false),
  cost: cents.nullable().default(null),
  why: str(400).nullable().default(null),
  needs: z.enum(["price", "choice"]).nullable().default(null),
  /** Smart suggestion of this line (see LineInput.sv); null = added by hand (kept on refill). */
  sv: z.object({ name: str(160), variant: str(160), qty: z.number(), price: cents, discount: pct, k: str(40).optional() }).nullable().default(null),
  fx: FxSchema.nullable().default(null),
  qf: str(300).nullable().default(null),
  /** Priced from a supplier («Цена от поставщика»). */
  supplier: SupplierLink.nullable().optional(),
  /**
   * A row of a product block (owner 16.12, №439): lining «Odere», a sewn-on decorative tape / fringe, the bottom fabric «Audums (apakša)»
   * of a combined curtain. Shown, summed and printed inside that block (`block` = its id), counted like an extra row; a block that is
   * gone → a row of «Карниз и монтаж».
   */
  attach: z.object({ block: str(40), as: z.enum(["lining", "trim", "bottom"]) }).nullable().optional(),
});
export type ExtraInput = z.infer<typeof ExtraInput>;

export const PositionInput = z.object({
  id: str(40),
  room: str(120).default(""),
  productType: str(120).default(""),
  windows: z.number().int().min(1).max(200).default(1),
  /** Loga platums / augstums, metres. */
  width: qty.default(null),
  height: qty.default(null),
  /** «Размер карниза вписать сюда» (M31), metres. null = window width. */
  cornice: qty.default(null),
  blocks: z.array(BlockInput).max(12).default([]),
  extras: z.array(ExtraInput).max(40).default([]),
  montage: z.object({ kind: z.enum(MONTAGE_KINDS).default("curtain"), price: cents.nullable().default(null), why: str(400).optional(), sv: cents.optional(),
    /** Montage price formula in euros («4.8 × 16 + 30») and a hand one. */
    fx: FxSchema.optional(), qf: str(300).optional() }).default({ kind: "curtain", price: null }),
  note: str(500).default(""),
  /**
   * Smart fill of this position: what was understood (`input`, a SmartPosition of src/lib/estimates/smart) and the defaults it
   * took for human choices (`assumptions`, shown as chips; choosing one re-runs the fill). null = typed by hand.
   */
  smart: z.object({
    input: z.record(z.string(), z.unknown()),
    assumptions: z.array(z.object({ key: str(40), item: z.number().int().optional(), text: str(400), options: z.array(z.object({ value: str(40), label: str(80) })).max(8).optional() })).max(30).default([]),
    /**
     * Suggested «Papildus» rows the person deleted (`k:<kind>` — brackets, runners…, or `n:<name>|<variant>`): a refill (a new size,
     * a chip, the assistant) does not bring them back (owner 15.12, №437: «Kronšteini 8 gab.» came back as new).
     */
    removed: z.array(str(200)).max(40).optional(),
  }).nullable().default(null),
});
export type PositionInput = z.infer<typeof PositionInput>;

export const PaymentRow = z.object({ label: str(80).default(""), date: str(10).default(""), amount: cents.nullable().default(null) });
export type PaymentRow = z.infer<typeof PaymentRow>;

export const EstimateDoc = z.object({
  v: z.literal(1).default(1),
  number: str(40).default(""),
  /** Pasūtījuma specifikācija … no <date>, YYYY-MM-DD. */
  date: str(10).default(""),
  client: z.object({ name: str(160).default(""), address: str(240).default(""), phone: str(60).default("") }).default({ name: "", address: "", phone: "" }),
  orderNo: str(40).default(""),
  orderDate: str(10).default(""),
  /** «Priekšlaicīga pasūtījuma izpilde» — free text (date / yes). */
  early: str(80).default(""),
  /** «Izstrādājuma veids» of the summary; empty = joined from the positions. */
  productType: str(160).default(""),
  positions: z.array(PositionInput).max(60).default([]),
  delivery: z.object({
    mode: z.enum(["company", "client"]).default("company"),
    /** Key of a delivery zone of the rules, or "manual". */
    zone: str(40).default("riga"),
    price: cents.nullable().default(null),
    place: str(120).default(""),
    /** The smart fill's explanation of the delivery price. */
    why: str(400).optional(),
    fx: FxSchema.optional(),
    qf: str(300).optional(),
  }).default({ mode: "company", zone: "riga", price: null, place: "" }),
  montageMode: z.enum(["with", "without"]).default("with"),
  /** Header fee lines under transport (sheet variant B1, D19: measurement, designer visit…), cents, added to the total. */
  fees: z.array(z.object({ name: str(120).default(""), price: cents.default(0),
    /** The supplier whose transport this fee is (transport.ts): a stable link, kept when the row is renamed; never printed. */
    supplier: z.enum(["anwis", "zaluzi", "dextera"]).optional() })).max(6).default([]),
  /** «Stāvu skaits» (variant B2, D13): optional multiplier of all positions (identical floors). 1 = off. */
  floors: z.number().int().min(1).max(50).default(1),
  discount: pct.default(0),
  notes: str(4000).default(""),
  payments: z.array(PaymentRow).max(6).default([]),
  /** «Citi» of the cost section, cents. */
  costOther: cents.default(0),
  language: z.enum(ESTIMATE_LANGS).default("lv"),
});
export type EstimateDoc = z.infer<typeof EstimateDoc>;

// ------------------------------------------------------------------ rules and catalog (loaded from DB / seed)

export type KindRule = {
  /** Default gathering ratio. */
  fold: number;
  /** Fabric metres = base × fold + allowance (hems, side turns, shrinkage). */
  allowance: number;
  /** Roman: fabric metres = height + romanAdd (one drop), work = width × height m². */
  romanAdd?: number;
  /** Work quantity = height × workHeight + fabric metres × workMeters (sheet: tulle 2/2, dense 4/3). */
  workHeight: number;
  workMeters: number;
  /** Price of one unit of work, cents. */
  workPrice: number;
  /** Purchase price of a unit of work; null = unknown (never invented). */
  workCost: number | null;
  /** Tape (Lenta): false for roman / other. */
  tape: boolean;
  hooks: boolean;
};

export type DeliveryZone = { key: string; label: string; price: number | null; places: string[] };

export type EstimateRules = {
  version: string;
  vatRate: number;
  kinds: Record<BlockKind, KindRule>;
  /** Tape metres = fabric metres + tapeExtra. */
  tapeExtra: number;
  /** Fabric is sold in 10 cm: width-mode metres are rounded UP to this step (B-rules: ceil_0.1(W*k + allowance)). 0 = no rounding. */
  fabricRound: number;
  tapeName: string;
  tapePrice: number;
  tapeCost: number | null;
  hooksPerMeter: number;
  hookPrice: number;
  hookCost: number;
  /** "none" keeps 50.7 like the sheet; "ceil" → whole hooks. */
  hooksRound: "none" | "ceil";
  montage: { perMeter: number; base: number; blinds: number; blindsMin: number };
  delivery: DeliveryZone[];
  /** Default prepayment rows (labels of the sheet). */
  paymentLabels: string[];
  /** Tkalns purchase (ex VAT) → sell price incl. VAT (D-rules: ×1.21 × 2.00 = 2.42). */
  tkalnsMarkup: number;
  /** Coefficients of the smart fill (src/lib/estimates/smart/rules.ts); absent → its defaults. */
  smart?: SmartRules;
  /** Supplier blinds: sell = purchase × vat × markup + transport (cents). Absent → src/lib/suppliers/formula.ts defaults. */
  suppliers?: { vat: number; markup: number; transport: number };
  /** ZALUZI.LV / Dextera (owner 15.12): each its own sell = purchase × vat × markup; transport (cents) once per estimate as a fee line, 0 = none. */
  zaluzi?: { vat: number; markup: number; transport: number };
  dextera?: { vat: number; markup: number; transport: number };
  /** ANWIS (owner 15.12): sell = price-list price × (1 − discount) × markup; transport (cents) once per estimate as a fee line. */
  anwis?: { discount: number; markup: number; transport: number };
  /**
   * «Правила расчёта» (16.12): the calculation methods changed since version 1 (key → formula in words, version), see
   * src/lib/estimates/formulas/registry.ts. Loaded from `estimate_formulas`, frozen into a new estimate's `rules_snap`; absent = the code.
   */
  formulas?: Record<string, { text: string; version: number }>;
};

export type CatalogKind = "fabric" | "tape" | "service" | "rail" | "blind" | "hardware" | "tkalns" | "roman_mech";
export type CatalogItem = {
  id: string; kind: CatalogKind; code: string; name: string; unit: string;
  /** Sale price, cents (VAT incl.); null = not sold as such. */
  price: number | null;
  /** Purchase price, cents; null = unknown. */
  cost: number | null;
  /** Fabric: block kind it usually is (tulle / blackout / curtain), roll width cm, note… */
  data: Record<string, unknown>;
};

// ------------------------------------------------------------------ rules editing (the price screen)

const kindRule = z.object({
  fold: z.number().min(0.5).max(6), allowance: z.number().min(0).max(5), romanAdd: z.number().min(0).max(5).optional(),
  workHeight: z.number().min(0).max(20), workMeters: z.number().min(0).max(20), workPrice: cents, workCost: cents.nullable(), tape: z.boolean(), hooks: z.boolean(),
});
/** The whole rules object as the price screen sends it (validated; stored over the defaults). */
export const RulesInput = z.object({
  version: str(60).default("manual"),
  vatRate: z.number().min(0).max(50),
  kinds: z.object({ tulle: kindRule, curtain: kindRule, blackout: kindRule, roman: kindRule, other: kindRule }),
  tapeExtra: z.number().min(0).max(5), fabricRound: z.number().min(0).max(1), tapeName: str(40), tapePrice: cents, tapeCost: cents.nullable(),
  hooksPerMeter: z.number().min(0).max(100), hookPrice: cents, hookCost: cents, hooksRound: z.enum(["none", "ceil"]),
  montage: z.object({ perMeter: cents, base: cents, blinds: cents, blindsMin: cents }),
  delivery: z.array(z.object({ key: z.string().regex(/^[a-z0-9_-]{1,30}$/), label: str(120), price: cents.nullable(), places: z.array(str(60)).max(80) })).min(1).max(20),
  paymentLabels: z.array(str(80)).min(1).max(6),
  tkalnsMarkup: z.number().min(0.5).max(10),
  smart: SmartRules.optional(),
  suppliers: z.object({ vat: z.number().min(1).max(3), markup: z.number().min(0.5).max(20), transport: cents }).optional(),
  zaluzi: z.object({ vat: z.number().min(1).max(3), markup: z.number().min(0.1).max(20), transport: cents }).optional(),
  dextera: z.object({ vat: z.number().min(1).max(3), markup: z.number().min(0.1).max(20), transport: cents }).optional(),
  anwis: z.object({ discount: z.number().min(0).max(0.95), markup: z.number().min(0.1).max(20), transport: cents }).optional(),
});
