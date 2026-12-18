/**
 * «Загрузить прайс (PDF / фото)» — the pure part (no DB, no model, no files): the shape of what the reader returns, cleaning of it,
 * matching with the catalog («новая» / «уже есть»), the price comparison «было → стало» and the plan of what «Добавить» does.
 * Shared by the server (preview, apply) and the review window, so both always agree. Nothing here invents a value:
 * what the document does not say stays empty.
 */
import { z } from "zod";
import { BLOCK_KINDS, type CatalogKind } from "./types";

/** The kinds of the price screen's tabs that a document can fill (roman matrices, rates, montage, delivery are typed by hand). */
export const IMPORT_KINDS = ["fabric", "tape", "service", "rail", "blind", "hardware", "tkalns"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
export const isImportKind = (k: string): k is ImportKind => (IMPORT_KINDS as readonly string[]).includes(k);

/** Tab of the screen a kind lives on («Ткани», «Ленты», «Услуги и жалюзи», Tkalns). */
export type ImportGroup = "fabric" | "tape" | "service" | "tkalns";
export const GROUPS: ImportGroup[] = ["fabric", "tape", "service", "tkalns"];
export const groupOf = (k: string): ImportGroup => (k === "fabric" ? "fabric" : k === "tape" ? "tape" : k === "tkalns" ? "tkalns" : "service");
export const kindsOfGroup = (g: ImportGroup): ImportKind[] => (g === "fabric" ? ["fabric"] : g === "tape" ? ["tape"] : g === "tkalns" ? ["tkalns"] : ["service", "rail", "blind", "hardware"]);

export const PRICE_TYPES = ["sell", "cost"] as const;
export type PriceType = (typeof PRICE_TYPES)[number];

/** One line as the reader returns it (euros as printed; nothing computed). */
export const ReadRow = z.object({
  kind: z.enum(IMPORT_KINDS).meta({ description: "Вид строки из списка (ткань, лента, услуга, карниз/шина, жалюзи, комплектующие, tkalns)" }),
  name: z.string().min(1).max(200).meta({ description: "Название ровно как в документе" }),
  aliases: z.array(z.string().max(120)).max(12).default([]).meta({ description: "Другие написания этой же позиции, которые видны в документе (артикул, код, название на другом языке). Не придумывать" }),
  blockKind: z.enum(BLOCK_KINDS).nullable().default(null).meta({ description: "Только для ткани: tulle — тюль, curtain — портьеры, blackout — плотные (BO), roman — римские, other — другое; null если в документе не видно" }),
  price: z.number().min(0).max(1_000_000).nullable().default(null).meta({ description: "Цена за единицу, € как напечатано (12,50 → 12.5). null если цены в строке нет" }),
  priceType: z.enum(["sell", "cost", "unknown"]).default("unknown").meta({ description: "sell — цена для клиента (розница), cost — закупочная; по названию колонки в документе, иначе unknown" }),
  unit: z.string().max(16).nullable().default(null).meta({ description: "Единица как в документе (m, gab., kompl.), иначе null" }),
  rollWidth: z.number().min(0).max(10).nullable().default(null).meta({ description: "Только ткань: ширина рулона в МЕТРАХ (140 см → 1.4), если указана" }),
  rollHeight: z.number().min(0).max(10).nullable().default(null).meta({ description: "Только ткань: высота рулона / полотна в метрах, если указана" }),
  section: z.string().max(120).nullable().default(null).meta({ description: "Только tkalns: раздел документа" }),
  variant: z.string().max(80).nullable().default(null).meta({ description: "Только tkalns: вариант (цвет, длина), если есть" }),
});
export type ReadRow = z.infer<typeof ReadRow>;

export const ReadOutput = z.object({
  rows: z.array(ReadRow).max(150).default([]).meta({ title: "Строки прайса", description: "Только то, что реально написано в этой части документа" }),
  readable: z.boolean().default(true).meta({ description: "false — это не прайс, нечитаемо или цен нет совсем" }),
  note: z.string().max(300).default("").meta({ description: "Одна фраза по-русски, только если часть документа не прочиталась" }),
});
export type ReadOutput = z.infer<typeof ReadOutput>;

/** A line of the review window. `price` is in euros, the way the person types it. */
export type ImportRow = {
  key: string; kind: ImportKind; name: string; aliases: string[]; blockKind: (typeof BLOCK_KINDS)[number] | null; unit: string | null;
  price: number | null; priceType: "sell" | "cost" | "unknown"; rollWidth: number | null; rollHeight: number | null; section: string | null; variant: string | null;
  file: string; warn: string | null;
};

// ------------------------------------------------------------------ names

/** «Žalūzija  MV-2200» → «zaluzija mv 2200»: marks, case, punctuation and spaces do not make a different name. */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const uniq = <T,>(a: T[]) => [...new Set(a)];
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

const toCents = (euro: number | null) => (euro === null ? null : Math.round(euro * 100));
export const euroToCents = toCents;

/** Does the text of the document contain this price as a number (12,50 / 12.50 / 12,5 / 12)? Used to refuse a price the document never printed. */
export function textHasPrice(text: string, price: number): boolean {
  const flat = text.replace(/\s+/g, " ");
  const forms = new Set<string>();
  const fixed = price.toFixed(2);
  forms.add(fixed); forms.add(fixed.replace(".", ","));
  const short = String(Math.round(price * 100) / 100);
  forms.add(short); forms.add(short.replace(".", ","));
  if (Number.isInteger(price)) { forms.add(`${price},00`); forms.add(`${price}.00`); forms.add(`${price},-`); }
  for (const f of forms) {
    const re = new RegExp(`(^|[^\\d.,])${f.replace(/[.,]/g, "[.,]")}(?![\\d])`);
    if (re.test(flat)) return true;
  }
  return false;
}

/**
 * The reader's lines → the lines of the window: trimmed, impossible values dropped to empty, an exact repeat of the same name merged
 * (the first one stays), and — for a document with a text layer — a price the text never prints is removed (never a guessed number).
 */
export function cleanRows(rows: ReadRow[], file: string, text?: string | null): ImportRow[] {
  const seen = new Set<string>();
  const out: ImportRow[] = [];
  for (const r of rows) {
    const name = r.name.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!name) continue;
    const id = `${groupOf(r.kind)}|${fold(name)}|${fold(r.variant ?? "")}`;
    if (seen.has(id)) continue;
    seen.add(id);
    let price = r.price !== null && Number.isFinite(r.price) && r.price >= 0 ? Math.round(r.price * 100) / 100 : null;
    let warn: string | null = null;
    if (price !== null && text && !textHasPrice(text, price)) { price = null; warn = "price"; }
    const isFabric = r.kind === "fabric";
    out.push({
      key: `${out.length}:${id}`, kind: r.kind, name,
      aliases: uniq(r.aliases.map((a) => a.replace(/\s+/g, " ").trim()).filter((a) => a && fold(a) !== fold(name))).slice(0, 12),
      blockKind: isFabric ? r.blockKind : null, unit: r.unit?.trim() || null,
      price, priceType: r.priceType,
      rollWidth: isFabric && r.rollWidth && r.rollWidth > 0 ? r.rollWidth : null, rollHeight: isFabric && r.rollHeight && r.rollHeight > 0 ? r.rollHeight : null,
      section: r.kind === "tkalns" ? r.section?.trim() || null : null, variant: r.kind === "tkalns" ? r.variant?.trim() || null : null,
      file, warn,
    });
  }
  return out;
}

/** Merge the lines of several parts / files: one line per name (the first wins). */
export function mergeRows(parts: ImportRow[][]): ImportRow[] {
  const seen = new Set<string>();
  const out: ImportRow[] = [];
  for (const r of parts.flat()) {
    const id = `${groupOf(r.kind)}|${fold(r.name)}|${fold(r.variant ?? "")}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ ...r, key: `${out.length}:${id}` });
  }
  return out;
}

/** The type of the prices of a whole file: the one most lines say; «sell» when nothing is said. */
export function dominantPriceType(rows: Pick<ImportRow, "priceType" | "price">[]): PriceType {
  let sell = 0, cost = 0;
  for (const r of rows) { if (r.price === null) continue; if (r.priceType === "sell") sell++; else if (r.priceType === "cost") cost++; }
  return cost > sell ? "cost" : "sell";
}

// ------------------------------------------------------------------ matching with the catalog

export type CatalogLike = { id: string; kind: string; code: string; name: string; price: number | null; cost: number | null; active: boolean; data: Record<string, unknown> };
/** Rows of the rates / montage / delivery tabs live in the catalog too, but a price list never fills them. */
const RATE_CODE = /^(work:|hook$|montage:|delivery:|tape:default$)/;
const keysOf = (name: string, aliases: string[]) => uniq([name, ...aliases].map(fold).filter((k) => k.length >= 2));

type Indexed = { g: ImportGroup; rate: boolean; name: string; keys: string[]; variant: string };
/** Rows are immutable (a new object per change), so their keys are folded once. */
const INDEX = new WeakMap<object, Indexed>();
const indexed = (it: CatalogLike): Indexed => {
  let x = INDEX.get(it);
  if (!x) { x = { g: groupOf(it.kind), rate: RATE_CODE.test(it.code), name: fold(it.name), keys: keysOf(it.name, strs(it.data.aliases)), variant: fold(String(it.data.variant ?? "")) }; INDEX.set(it, x); }
  return x;
};

/**
 * The catalog row this line is already: same tab, same name or one of «другие написания» (either side). Exact name beats alias; an
 * active row beats a removed one. Tkalns lines also have to agree on the variant when both name one.
 */
export function matchCatalog(row: Pick<ImportRow, "kind" | "name" | "aliases" | "variant">, items: readonly CatalogLike[]): CatalogLike | null {
  const g = groupOf(row.kind);
  const mine = keysOf(row.name, row.aliases);
  const nameKey = fold(row.name);
  const variant = fold(row.variant ?? "");
  let best: { it: CatalogLike; score: number } | null = null;
  for (const it of items) {
    const ix = indexed(it);
    if (ix.g !== g || ix.rate) continue;
    if (g === "tkalns" && variant && ix.variant && variant !== ix.variant) continue;
    let score = 0;
    if (ix.name === nameKey) score = 3;
    else if (ix.keys.includes(nameKey)) score = 2;
    else if (mine.some((k) => ix.keys.includes(k))) score = 1;
    if (!score) continue;
    score = score * 4 + (it.active ? 2 : 0) + (it.kind === row.kind ? 1 : 0);
    if (!best || score > best.score) best = { it, score };
  }
  return best?.it ?? null;
}

export type PriceStatus = "new" | "same" | "changed" | "noprice";
/** «было → стало»: what the catalog has now (in the chosen type of price) against the line. */
export function priceStatus(row: Pick<ImportRow, "price">, match: Pick<CatalogLike, "price" | "cost"> | null, type: PriceType): { status: PriceStatus; was: number | null } {
  if (!match) return { status: "new", was: null };
  const was = type === "cost" ? match.cost : match.price;
  if (row.price === null) return { status: "noprice", was };
  return { status: was === toCents(row.price) ? "same" : "changed", was };
}

// ------------------------------------------------------------------ what «Добавить» does

/** What the window sends: only the ticked lines, with the prices in cents. */
export const ApplyRow = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"), kind: z.enum(IMPORT_KINDS), name: z.string().trim().min(1).max(200), aliases: z.array(z.string().max(120)).max(12).default([]),
    unit: z.string().max(16).nullable().default(null), price: z.number().int().min(0).max(1_000_000_000).nullable().default(null), cost: z.number().int().min(0).max(1_000_000_000).nullable().default(null),
    blockKind: z.enum(BLOCK_KINDS).nullable().default(null), rollWidth: z.number().min(0).max(10).nullable().default(null), rollHeight: z.number().min(0).max(10).nullable().default(null),
    section: z.string().max(120).nullable().default(null), variant: z.string().max(80).nullable().default(null),
  }),
  z.object({ action: z.literal("update"), id: z.string().uuid(), price: z.number().int().min(0).max(1_000_000_000).nullable().optional(), cost: z.number().int().min(0).max(1_000_000_000).nullable().optional() }),
]);
export type ApplyRow = z.infer<typeof ApplyRow>;

export type PlanStep =
  | { op: "create"; row: Extract<ApplyRow, { action: "create" }> }
  | { op: "update"; id: string; price?: number | null; cost?: number | null; restore: boolean };
export type Plan = { steps: PlanStep[]; skipped: { name: string; why: "exists" | "repeat" | "gone" }[] };

/**
 * The plan of one «Добавить» against the catalog AS IT IS NOW (not as the window saw it): a new line that the catalog already has
 * (somebody added it meanwhile, or the same name came twice) is skipped, never duplicated; an update of a row that is gone is skipped.
 * Nothing is ever removed.
 */
export function planApply(rows: readonly ApplyRow[], items: readonly CatalogLike[], withCost: boolean): Plan {
  const steps: PlanStep[] = [];
  const skipped: Plan["skipped"] = [];
  const taken: CatalogLike[] = [];
  const touched = new Set<string>();
  for (const r of rows) {
    if (r.action === "update") {
      const it = items.find((x) => x.id === r.id);
      if (!it) { skipped.push({ name: r.id, why: "gone" }); continue; }
      if (touched.has(it.id)) { skipped.push({ name: it.name, why: "repeat" }); continue; }
      touched.add(it.id);
      steps.push({ op: "update", id: it.id, ...(r.price !== undefined ? { price: r.price } : {}), ...(withCost && r.cost !== undefined ? { cost: r.cost } : {}), restore: !it.active });
      continue;
    }
    const probe = { kind: r.kind, name: r.name, aliases: r.aliases, variant: r.variant };
    if (matchCatalog(probe, items) || matchCatalog(probe, taken)) { skipped.push({ name: r.name, why: matchCatalog(probe, items) ? "exists" : "repeat" }); continue; }
    taken.push({ id: `new:${taken.length}`, kind: r.kind, code: "", name: r.name, price: null, cost: null, active: true, data: { aliases: r.aliases, variant: r.variant } });
    steps.push({ op: "create", row: withCost ? r : { ...r, cost: null } });
  }
  return { steps, skipped };
}
