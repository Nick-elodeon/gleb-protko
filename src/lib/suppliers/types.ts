/** Shared types of the supplier connectors (src/lib/suppliers). */
import type { AnySupplier, SupplierId } from "../db/schema/suppliers";

export type { AnySupplier, SupplierId };

/** Where a connector gets the owner's login and keeps the supplier's session (DB in production, memory in tests). */
export type SessionStore = {
  creds(): Promise<{ company?: string; login: string; password: string }>;
  loadToken(): Promise<{ token: string; exp: Date | null } | null>;
  saveToken(token: string | null, exp: Date | null): Promise<void>;
};

/** One option of a field in the picker. `group` — colour group / fabric price group; `kp` — dborders kpId (colours by fulfillment). */
export type UiOption = { id: string; text: string; def?: boolean; group?: string; kp?: string | null };

/**
 * One choice of a product as the dialog shows it. `price` — it changes the price (shown first; the rest under «Ещё параметры»).
 * `colour` — a long searchable list (dborders colours by the chosen fulfillment `parent`, Dextera fabrics).
 */
export type UiField = {
  id: string; label: string; kind: "select" | "colour" | "text" | "check"; required: boolean; price: boolean;
  options: UiOption[];
  /** dborders colours depend on the chosen Fulfillment option: options per parent option id. */
  parent?: string; byParent?: Record<string, UiOption[]>;
};

export type ProductView = {
  supplier: AnySupplier; key: string; title: string; path: string[];
  /** Units of the size inputs: dborders cm, Dextera m, ANWIS mm (its price list). */
  unit: "cm" | "m" | "mm";
  fields: UiField[];
  limits?: { wMin?: number; wMax?: number; hMin?: number; hMax?: number };
  syncedAt: string | null; snapshotAt: string | null;
};

/** «pricelist» — ANWIS: the supplier's published price list (edition in `edition`). */
export type PriceSource = "live" | "cache" | "snapshot" | "pricelist";
export type PriceAnswer = {
  /** Net purchase price, cents (null = size not allowed / unknown). */
  purchase: number | null;
  list?: number | null;
  allowed: boolean;
  /** Why the live price failed (owner-only diagnostics). */
  reason?: string;
  source: PriceSource;
  /** ISO time the price was taken. */
  at: string;
  /** Why it is not live («поставщик не ответил»), a supplier warning. */
  note?: string;
  /** Required choices that are missing (colour, fabric…): there is NO price until they are chosen (never a cache / snapshot price). */
  missing?: string[];
  /** ANWIS: the price list edition («2/2026»). */
  edition?: string;
};

/** dborders configuration field (as /api/finishedGood/configuration returns it). */
export type ZField = {
  fieldId: number; fieldName: string; type: "Text" | "Select" | "Fulfillment" | "Color" | "Checkbox" | string; format?: string | null;
  isRequired?: boolean; standard?: string | number | null; visible?: boolean; kpId?: number | null; connection?: unknown;
  options?: { id: number; text: string; listValue?: unknown; kpId?: number | null; comment?: string | null; isDefault?: boolean; visible?: boolean }[];
};
export type ZConfig = {
  configurationId: number; fields: ZField[];
  /** Colours per Fulfillment option id: [{id, text, g?}]. */
  colors?: Record<string, { id: number; text: string; g?: string }[]>;
  /** Fields whose options change the price (from the snapshot crawl): field ids. */
  priceFields?: number[];
  ids: { rwg: number; swg: number; type: number; subtype: number };
};

/** Dextera product configuration (product page + adjust_selections_website). */
export type DMeasure = { name: string; id: string; variable: string; attributeId: string | null };
export type DSelect = { name: string; attributeId: string; label: string; options: { id: string; text: string; selected?: boolean }[] };
export type DConfig = {
  url: string; tmpl: number; pid: number;
  measures: DMeasure[];
  selects: DSelect[];
  /** The fabric select's name (price groups from «[84]» in its option texts). */
  fabricSelect?: string | null;
  limits?: Record<string, { minimum_value?: number; warning_value?: number; maximum_value?: number }>;
  priceSelects?: string[];
};
