/**
 * «Помощник сметы» × каталог жалюзи поставщиков (owner 18.12, смета №439: «Монтаж на раму Б» → «не хватает данных»).
 * The model used to see only fabrics / cornices; now it also sees:
 *  - `blind_cards` — for every blind of the estimate its catalog card: the system, every choice field (name → variants, the current
 *    one) and the fabric colours (the ones the request names first). Only for blinds linked to a supplier product; unlinked blinds
 *    carry what the lookup found (status, colours, systems).
 *  - `catalog_candidates` — found on the SERVER from the request words (+ the last chat messages): fabric + colour → the systems that
 *    have it, priced with the same functions the editor uses (`price()` → `supplierSell`: purchase × the stored zaluzi formula), never
 *    with a number the person said. Words the catalog does not have are named (`not_in_catalog_words`), so the model asks with the
 *    catalog's own variants instead of guessing («ivory» → «cream»).
 * And it can change one choice of a linked blind (`setBlindChoice`: «монтаж» = «B», a colour, the control…): the field and the variant
 * are resolved here against the product's configuration («Б» = «B»; several → a question with buttons, never an open question).
 * Purchase prices are never sent to the model (like the rest of the estimate): sell prices only.
 */
import type { SupplierProduct } from "@/lib/db/schema/suppliers";
import { t } from "@/i18n";
import type { BlindItem, BlindType, Opening } from "./smart/types";
import type { EstimateDoc, EstimateRules } from "./types";
import { catalogRows, supplierSell, type PriceFn } from "../suppliers/blinds";
import { colourLabel, matchBlind, NOISE, same, tokens, choicesOf, type BlindCandidate, type CatalogRow } from "../suppliers/match";
import { productRow, productView } from "../suppliers/catalog";
import { supplierName } from "../suppliers/line";
import { fullChoices, price } from "../suppliers/price";
import type { SupplierId, UiField, UiOption } from "../suppliers/types";
import { smartPositionWithSize } from "./fill";
import { itemsOf, OpError, posLabel, type StoredOp } from "./assistant-ops";

/** Words that make a request about blinds' catalog data (the light trigger for facts about systems that are not in the estimate yet). */
export const BLIND_WORDS = /жалюз|ткан|монтаж|управлен|цвет|плисс|рулон|рольшт|зебр|кассет|\bрам[уы]\b|проем|проём|потол|стен[ауе]|шнур|audum|krāsa|montāž|vadīb|žalūz|plis|blind|fabric|colou?r|mount|vegas|cosiflor|\bsona\b|\bsnb\b/iu;
export const mentionsBlinds = (text: string) => BLIND_WORDS.test(text);

const KIND_WORDS: [RegExp, BlindType][] = [
  [/плисс|plis/iu, "plise"], [/зебр|день.?ночь|zebra|d\/n|duolight/iu, "zebra"], [/кассет|cassette/iu, "kasete"], [/рулон|рольшт|rullo|roller/iu, "rullo"],
  [/алюм|горизонт/iu, "alu"], [/вертик|vertical/iu, "vert"], [/дерев|bamboo|бамбук/iu, "koka"],
];

const e2 = (c: number) => Math.round(c) / 100;
const cap = <T,>(a: readonly T[], n: number) => a.slice(0, n);
const latin = (w: string) => /^[a-z0-9-]+$/i.test(w);

// ------------------------------------------------------------------ choice resolution

/** Cyrillic letters said for a latin option («Б» → B, «В» → B or V, «С» → C): every reading a one-letter answer may have. */
const LETTERS: Record<string, string[]> = {
  а: ["a"], б: ["b"], в: ["b", "v"], с: ["c"], д: ["d"], е: ["e"], ф: ["f"], г: ["g"], к: ["k"], л: ["l"], м: ["m"], н: ["n"], о: ["o"], п: ["p"], р: ["r"], т: ["t"], х: ["h", "x"], ё: ["e"],
};
/** A said token → the tokens it may mean (itself, and for a short Cyrillic word its latin readings). */
const reads = (w: string): string[] => (w.length <= 2 && LETTERS[w] ? [w, ...LETTERS[w]] : [w]);
const FABRIC_WORDS = new Set(["цвет", "цвета", "ткань", "ткани", "fabric", "colour", "color", "audums", "krāsa"]);
const sameAny = (said: string, cat: string) => reads(said).some((r) => same(r, cat));

export type ChoiceHit = { fieldId: string; fieldLabel: string; optionId: string; optionText: string; before: string | null };
export type ChoiceMiss = { kind: "nofield" | "ambiguous_field" | "nooption" | "ambiguous"; fieldLabel?: string; options: string[] };

/** The options a field offers now (a colour list depends on the chosen «выполнение»). */
export function fieldOptions(f: UiField, full: Record<string, string>): UiOption[] {
  if (!f.byParent) return f.options;
  const parent = f.parent ? full[f.parent] : undefined;
  const list = (parent !== undefined ? f.byParent[parent] : undefined) ?? f.byParent["*"];
  return list ?? Object.values(f.byParent).flat();
}

type Scored = { o: UiOption; extra: number; exact: boolean };
function scoreOptions(opts: readonly UiOption[], said: string): Scored[] {
  const st = tokens(said).filter((w) => !NOISE.has(w));
  if (!st.length) return [];
  const out: Scored[] = [];
  for (const o of opts) {
    const ot = tokens(o.text);
    if (!st.every((w) => ot.some((c) => sameAny(w, c)))) continue;
    const left = ot.filter((c) => !st.some((w) => sameAny(w, c)));
    const exact = left.length === 0 && ot.length === st.length;
    out.push({ o, extra: left.reduce((s, c) => s + (/^\d+$/.test(c) ? 1 : 2), 0), exact });
  }
  return out.sort((a, b) => Number(b.exact) - Number(a.exact) || a.extra - b.extra);
}

/** The single best option of the said value, or the options it may mean (the closest first). */
function pickOption(opts: readonly UiOption[], said: string): { hit: UiOption } | { many: UiOption[] } | null {
  const sc = scoreOptions(opts, said);
  if (!sc.length) return null;
  const best = sc.filter((x) => x.exact === sc[0].exact && x.extra === sc[0].extra);
  return best.length === 1 ? { hit: best[0].o } : { many: best.map((x) => x.o) };
}

/**
 * «монтаж» + «Б» on a product → the field and its option. A short word near the field name is a variant (Б → B); the field is found by
 * its name (words may be partial: «управ» → «управление»), else by the variant when only one field has it.
 */
export function resolveChoice(row: SupplierProduct, choices: Record<string, string>, fieldSaid: string, valueSaid: string): { hit: ChoiceHit } | { miss: ChoiceMiss } {
  const v = productView(row);
  const full = fullChoices(row, choices);
  const fields = v.fields.filter((f) => f.kind !== "text" || f.options.length);
  const labels = (fs: UiField[]) => fs.map((f) => f.label);
  const hitOf = (f: UiField, o: UiOption): { hit: ChoiceHit } => {
    const cur = fieldOptions(f, full).find((x) => x.id === full[f.id]);
    return { hit: { fieldId: f.id, fieldLabel: f.label, optionId: o.id, optionText: f.kind === "colour" ? colourLabel(o.text) : o.text, before: cur ? (f.kind === "colour" ? colourLabel(cur.text) : cur.text) : null } };
  };
  const inField = (f: UiField): { hit: UiOption } | { many: UiOption[] } | null => pickOption(fieldOptions(f, full), valueSaid);
  const ft = tokens(fieldSaid).filter((w) => !NOISE.has(w));
  let cands: UiField[] = [];
  if (ft.length) {
    const exact = fields.filter((f) => tokens(f.label).join(" ") === ft.join(" "));
    cands = exact.length ? exact : fields.filter((f) => { const lt = tokens(f.label); return ft.every((w) => lt.some((c) => same(w, c))); });
  }
  if (cands.length > 1) { const withValue = cands.filter((f) => inField(f)); if (withValue.length) cands = withValue; }

  // «цвет» / «ткань» said alone: the fabric's colour list is meant (the other «цвет …» fields are named by their second word)
  const rawFt = tokens(fieldSaid);
  if (!cands.length && rawFt.length && rawFt.every((w) => FABRIC_WORDS.has(w))) { const col = fields.filter((f) => f.kind === "colour"); if (col.length === 1) cands = col; }
  if (!cands.length) {
    // no field named (or not found): the field is the one that has this variant
    const has = fields.filter((f) => f.options.length || f.byParent).filter((f) => { const r = inField(f); return r && "hit" in r; });
    if (has.length === 1) cands = has;
    else return { miss: has.length > 1 ? { kind: "ambiguous_field", options: labels(has) } : { kind: "nofield", options: labels(fields.filter((f) => f.options.length || f.byParent)) } };
  }
  if (cands.length > 1) return { miss: { kind: "ambiguous_field", options: labels(cands) } };
  const f = cands[0];
  const r = inField(f);
  if (!r) {
    // not in the catalog: the closest variants (any said word in them), else the first ones — never an invented value
    const all = fieldOptions(f, full);
    const st = tokens(valueSaid).filter((w) => !NOISE.has(w));
    const near = all.filter((o) => { const ot = tokens(o.text); return st.some((w) => ot.some((c) => sameAny(w, c))); });
    return { miss: { kind: "nooption", fieldLabel: f.label, options: cap(near.length ? near : all, 8).map((o) => (f.kind === "colour" ? colourLabel(o.text) : o.text)) } };
  }
  if ("many" in r) return { miss: { kind: "ambiguous", fieldLabel: f.label, options: cap(r.many, 8).map((o) => (f.kind === "colour" ? colourLabel(o.text) : o.text)) } };
  return hitOf(f, r.hit);
}

/** The blind item a stored/model op points at (position id or number), with its supplier link. */
function linkedItem(doc: EstimateDoc, pid: string | undefined, item: number, pos?: number): { it: BlindItem } {
  const p = doc.positions.find((x) => x.id === pid);
  const it = p ? itemsOf(p)[item - 1] : undefined;
  if (!p || !it || it.type !== "blind" || !it.supplier) throw new OpError(t("estimates.assistant.err.choiceItem", { pos: pos ?? (p ? doc.positions.indexOf(p) + 1 : "?"), n: item }));
  return { it };
}

export type ChoiceAsk = { question: string; options: string[] };

/**
 * `setBlindChoice` ops of the model → resolved against the catalog (field id + option id pinned, the value before kept for «было»).
 * What is ambiguous or not in the catalog is NOT applied: it becomes a question with the catalog's variants as buttons.
 */
export async function pinChoices(doc: EstimateDoc, ops: StoredOp[]): Promise<{ ops: StoredOp[]; asks: ChoiceAsk[] }> {
  const out: StoredOp[] = [];
  const asks: ChoiceAsk[] = [];
  for (const op of ops) {
    if (op.op !== "setBlindChoice") { out.push(op); continue; }
    const { it } = linkedItem(doc, op.pid, op.item);
    const s = it.supplier!;
    const row = await productRow(s.supplier as SupplierId, s.product);
    if (!row) throw new OpError(t("estimates.assistant.err.choiceItem", { pos: "?", n: op.item }));
    const r = resolveChoice(row, s.choices, op.field, op.value);
    if ("hit" in r) { out.push({ ...op, fieldId: r.hit.fieldId, optionId: r.hit.optionId, field: r.hit.fieldLabel, value: r.hit.optionText, before: r.hit.before }); continue; }
    const m = r.miss;
    const q = m.kind === "ambiguous" ? t("estimates.assistant.ask.choice", { field: m.fieldLabel ?? op.field })
      : m.kind === "nooption" ? t("estimates.assistant.ask.value", { field: m.fieldLabel ?? op.field, value: op.value })
      : t("estimates.assistant.ask.field", { value: op.value });
    asks.push({ question: q, options: m.options.slice(0, 8) });
  }
  return { ops: out, asks };
}

/** Prices a choice change through the same function the editor's dialog uses and puts the answer on the item (like `repriceBlinds`). */
export async function applyBlindChoice(it: BlindItem, fieldId: string, optionId: string, o: { rules: EstimateRules; priceFn?: PriceFn }): Promise<void> {
  const s = it.supplier;
  if (!s) throw new OpError(t("estimates.assistant.err.choiceItem", { pos: "?", n: 0 }));
  const row = await productRow(s.supplier as SupplierId, s.product);
  if (!row) throw new OpError(t("estimates.assistant.err.choiceItem", { pos: "?", n: 0 }));
  const field = productView(row).fields.find((f) => f.id === fieldId);
  const choices = { ...s.choices, [fieldId]: optionId };
  let a: Awaited<ReturnType<PriceFn>>;
  try { a = await (o.priceFn ?? price)(s.supplier as SupplierId, s.product, choices, s.w, s.h); } catch { throw new OpError(t("estimates.assistant.err.choicePrice")); }
  if (!a.allowed) throw new OpError(t("estimates.assistant.err.choiceSize"));
  if (a.purchase === null) throw new OpError(t("estimates.assistant.err.choicePrice"));
  const hand = typeof it.price === "number" && s.purchase !== null && it.price !== supplierSell(s.supplier, s.purchase, o.rules).sell; // a price typed by hand stays
  const { sell, fx } = supplierSell(s.supplier, a.purchase, o.rules);
  const opt = field?.kind === "colour" ? fieldOptions(field, fullChoices(row, choices)).find((x) => x.id === optionId) : undefined;
  const colour = opt ? colourLabel(opt.text) : null;
  it.supplier = { ...s, choices: a.choices, purchase: a.purchase, list: a.list ?? null, source: a.source, at: a.at, fx, ...(colour ? { choiceText: colour.slice(0, 300) } : {}) };
  if (!hand) it.price = sell;
  if (colour) { it.veids = `${row.title}, ${colour}`.slice(0, 160); it.fabric = colour; }
  delete it.match;
}

/** «было → стало» of the choices an ops list changes (a choice usually changes no line text, only the supplier's configuration). */
export function choiceChanges(doc: EstimateDoc, ops: StoredOp[]): { where: string; field: string; before: string | null; after: string | null }[] {
  const out: { where: string; field: string; before: string | null; after: string | null }[] = [];
  for (const op of ops) {
    if (op.op !== "setBlindChoice") continue;
    const i = doc.positions.findIndex((p) => p.id === op.pid);
    if (i < 0) continue;
    out.push({ where: posLabel(doc.positions[i], i + 1), field: `${op.field} (${t("estimates.assistant.f.blind")})`, before: op.before ?? null, after: op.value });
  }
  return out;
}

/**
 * A price the person said for a blind that the catalog prices differently: the catalog's price (the supplier's price through the
 * formula) is kept next to it, the person's is applied as a hand price with a note.
 */
export async function priceNotes(doc: EstimateDoc, ops: StoredOp[], rules: EstimateRules, priceFn?: PriceFn): Promise<StoredOp[]> {
  const out: StoredOp[] = [];
  for (const op of ops) {
    if (op.op !== "setItem" || op.itemType !== "blind" || typeof op.set.priceEur !== "number") { out.push(op); continue; }
    const p = doc.positions.find((x) => x.id === op.pid);
    const it = p ? itemsOf(p)[op.item - 1] : undefined;
    const s = it && it.type === "blind" ? it.supplier : undefined;
    if (!s || s.supplier === "anwis") { out.push(op); continue; }
    let catalog: number | null = null;
    try {
      const a = await (priceFn ?? price)(s.supplier as SupplierId, s.product, s.choices, s.w, s.h);
      if (a.allowed && a.purchase !== null) catalog = supplierSell(s.supplier, a.purchase, rules).sell;
    } catch { catalog = null; }
    if (catalog === null && typeof it?.price === "number") catalog = it.price;
    const hand = Math.round(op.set.priceEur * 100);
    if (catalog === null || Math.abs(catalog - hand) < 1) { out.push(op); continue; }
    const note = t("estimates.assistant.priceDiff", { hand: fmt2(hand), catalog: fmt2(catalog), diff: fmt2(Math.abs(hand - catalog)), system: `${supplierName(s.supplier)} ${s.title}`.slice(0, 80) });
    out.push({ ...op, check: op.check ? `${op.check} ${note}`.slice(0, 400) : note });
  }
  return out;
}
const fmt2 = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");

// ------------------------------------------------------------------ facts

type Field = { field: string; current: string | null; options: string[]; more?: number };
type Card = Record<string, unknown>;

const optText = (f: UiField, o: UiOption) => (f.kind === "colour" ? colourLabel(o.text) : o.text);

/** The words of a text that may be a fabric / colour code: runs of latin words and numbers («SONA SNB ivory»). */
export function latinRuns(text: string): string[][] {
  const words = text.split(/[^\p{L}\d.\-]+/u).map((w) => w.replace(/^[.-]+|[.-]+$/g, "")).filter(Boolean);
  const runs: string[][] = [];
  let cur: string[] = [];
  for (const w of words) { if (latin(w)) cur.push(w); else { if (cur.length) runs.push(cur); cur = []; } }
  if (cur.length) runs.push(cur);
  return runs.filter((r) => r.some((w) => w.replace(/[^a-z]/gi, "").length >= 3));
}

function cardOf(row: SupplierProduct, choices: Record<string, string>, said: string[]): { fields: Field[]; fabric: Record<string, unknown> | null } {
  const v = productView(row);
  const full = fullChoices(row, choices);
  const fields: Field[] = [];
  let fabric: Record<string, unknown> | null = null;
  for (const f of v.fields) {
    const opts = fieldOptions(f, full);
    const cur = opts.find((o) => o.id === full[f.id]);
    if (f.kind === "colour") {
      const want = said.flatMap((w) => tokens(w)).filter((w) => !NOISE.has(w));
      const matching = want.length ? opts.filter((o) => { const ot = tokens(o.text); return want.some((w) => ot.some((c) => same(w, c))); }) : [];
      const families = new Map<string, number>();
      for (const o of opts) { const k = tokens(o.text)[0]; if (k) families.set(k, (families.get(k) ?? 0) + 1); }
      fabric = { field: f.label, current: cur ? colourLabel(cur.text) : null, count: opts.length, ...(matching.length ? { matching: cap(matching, 16).map((o) => colourLabel(o.text)) } : { families: cap([...families].sort((a, b) => b[1] - a[1]), 30).map(([k, n]) => `${k} (${n})`) }) };
      continue;
    }
    if (opts.length < 2) continue;
    fields.push({ field: f.label, current: cur ? optText(f, cur) : null, options: cap(opts, 14).map((o) => optText(f, o)), ...(opts.length > 14 ? { more: opts.length - 14 } : {}) });
  }
  return { fields, fabric };
}

const sizeOf = (it: { openings?: number[] }, openings: Opening[] | undefined) => openings?.[it.openings?.[0] ?? 0];

export type CatalogFactsOpts = { rows?: readonly CatalogRow[]; priceFn?: PriceFn; history?: string[] };
export type CatalogFacts = { blind_cards?: Card[]; catalog_candidates?: Card[]; catalog_search?: Card };

/** A hard cap on the characters of the catalog facts: option lists shrink first, then cards are dropped (the last ones). */
export function capFacts(f: CatalogFacts, max = 14_000): CatalogFacts {
  const size = (x: unknown) => JSON.stringify(x).length;
  const out: CatalogFacts = structuredClone(f);
  const shrink = [14, 8, 5, 3];
  for (const n of shrink) {
    if (size(out) <= max) return out;
    for (const c of out.blind_cards ?? []) {
      for (const k of ["fields"]) { const fl = c[k] as Field[] | undefined; if (fl) for (const x of fl) { if (x.options.length > n) { x.more = (x.more ?? 0) + x.options.length - n; x.options = x.options.slice(0, n); } } }
      const fb = c.fabric as { matching?: string[]; families?: string[] } | undefined;
      if (fb?.families && fb.families.length > n * 2) fb.families = fb.families.slice(0, n * 2);
      if (fb?.matching && fb.matching.length > n) fb.matching = fb.matching.slice(0, n);
    }
  }
  while (size(out) > max && (out.catalog_candidates?.length ?? 0) > 2) out.catalog_candidates!.pop();
  while (size(out) > max && (out.blind_cards?.length ?? 0) > 1) out.blind_cards!.pop();
  return out;
}

const timeout = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);

/**
 * Candidates of the catalog for the words of a request: fabric + colour → systems having it, each priced at the window's size by
 * `price()` and the zaluzi formula. Latin runs («SONA SNB ivory») are searched on their own and the whole text too; when nothing has
 * every word, the same run without one word is tried (so «ivory» that the catalog lacks still shows SONA SNB's real colours).
 */
export async function catalogCandidates(rows: readonly CatalogRow[], text: string, o: { kinds: BlindType[]; size: { w: number; h: number } | null; rules: EstimateRules; prefer?: string | null; priceFn?: PriceFn }): Promise<{ candidates: Card[]; notInCatalog: string[] }> {
  const queries: { q: string; dropped?: string }[] = [{ q: text }];
  const runs = latinRuns(text);
  for (const r of runs) queries.push({ q: r.join(" ") });
  const found = new Map<string, { c: BlindCandidate; dropped?: string }>();
  const run = (q: string, dropped?: string) => {
    for (const kind of o.kinds) {
      const m = matchBlind(rows, kind, q, { prefer: o.prefer, w: o.size?.w ?? null, h: o.size?.h ?? null });
      if (m.status !== "ok") continue;
      const best = colourLabel(m.chosen!.colour.text).toLowerCase();
      for (const c of m.systems.slice(0, 3)) {
        const k = `${c.supplier}:${c.key}:${c.colour.id}`;
        if (!found.has(k)) found.set(k, { c, ...(dropped ? { dropped } : {}) });
      }
      // other colours that match the words, one system each
      for (const col of m.colours.slice(1, 4)) {
        const other = matchBlind(rows, kind, col.text, { prefer: o.prefer, w: o.size?.w ?? null, h: o.size?.h ?? null });
        if (other.chosen && colourLabel(other.chosen.colour.text).toLowerCase() !== best) { const k = `${other.chosen.supplier}:${other.chosen.key}:${other.chosen.colour.id}`; if (!found.has(k)) found.set(k, { c: other.chosen, ...(dropped ? { dropped } : {}) }); }
      }
    }
  };
  for (const { q } of queries) run(q);
  if (!found.size) for (const r of runs.filter((x) => x.length >= 2)) for (let i = 0; i < r.length; i++) run(r.filter((_, j) => j !== i).join(" "), r[i]);
  const list = [...found.values()].sort((a, b) => Number(!!a.dropped) - Number(!!b.dropped) || a.c.extra - b.c.extra || (a.c.est ?? 1e12) - (b.c.est ?? 1e12)).slice(0, 6);

  const ask = o.priceFn ?? price;
  const candidates = await Promise.all(list.map(async ({ c, dropped }): Promise<Card> => {
    const base: Card = { supplier: supplierName(c.supplier), product: `${c.supplier}:${c.key}`, system: c.title, kind: c.kind, colour: colourLabel(c.colour.text), ...(c.named ? { named: true } : {}), ...(dropped ? { without_word: dropped } : {}) };
    if (!o.size) return { ...base, sellEur: null, note: "no_size" };
    try {
      const a = await timeout(ask(c.supplier as SupplierId, c.key, choicesOf(c), o.size.w, o.size.h), 8000);
      if (!a.allowed) return { ...base, sellEur: null, note: "size_not_made" };
      if (a.purchase === null) return { ...base, sellEur: null, note: "no_price" };
      return { ...base, sellEur: e2(supplierSell(c.supplier, a.purchase, o.rules).sell), size: `${o.size.w}×${o.size.h}`, source: a.source };
    } catch { return { ...base, sellEur: null, note: "no_price" }; }
  }));
  const said = tokens(text).filter((w) => !NOISE.has(w) && latin(w) && w.length >= 3 && !/^\d+$/.test(w));
  const seen = list.map(({ c }) => [...tokens(c.colour.text), ...tokens([...c.path.slice(1), c.title].join(" "))]);
  const notInCatalog = said.filter((w) => !seen.some((ts) => ts.some((t2) => same(w, t2))));
  return { candidates, notInCatalog: [...new Set(notInCatalog)].slice(0, 6) };
}

/**
 * The catalog part of the assistant's facts (see the header). `history` — the last requests of this chat (their words are searched
 * too when the request itself names nothing). Never throws: a catalog that cannot be read gives no facts.
 */
export async function catalogFacts(doc: EstimateDoc, text: string, rules: EstimateRules, o: CatalogFactsOpts = {}): Promise<CatalogFacts> {
  try {
    const cards: Card[] = [];
    const kinds = new Set<BlindType>();
    let size: { w: number; h: number } | null = null;
    const rowCache = new Map<string, SupplierProduct | null>();
    const said = [text, ...(o.history ?? []).slice(-2)];
    const saidWords = said.flatMap((s) => latinRuns(s).flat());
    for (let i = 0; i < doc.positions.length; i++) {
      const p = doc.positions[i];
      let items: ReturnType<typeof itemsOf> = [];
      try { items = itemsOf(p); } catch { items = []; }
      let openings: Opening[] | undefined;
      try { openings = smartPositionWithSize(p).input.openings; } catch { openings = undefined; }
      for (let k = 0; k < items.length; k++) {
        const it = items[k];
        if (it.type !== "blind") continue;
        kinds.add(it.blind);
        const op = sizeOf(it, openings);
        if (!size && op) size = { w: op.width, h: op.height };
        const base: Card = { pos: i + 1, item: k + 1, kind: it.blind };
        const s = it.supplier;
        if (s && s.supplier !== "anwis") {
          const key = `${s.supplier}:${s.product}`;
          if (!rowCache.has(key)) rowCache.set(key, await productRow(s.supplier as SupplierId, s.product));
          const row = rowCache.get(key);
          if (row) { const c = cardOf(row, s.choices, saidWords); cards.push({ ...base, system: `${supplierName(s.supplier)} ${row.title}`, product: key, size: `${s.w}×${s.h}`, ...(typeof it.price === "number" ? { sellEur: e2(it.price) } : {}), source: s.source, fields: c.fields, ...(c.fabric ? { fabric: c.fabric } : {}) }); continue; }
        }
        if (it.match) cards.push({ ...base, not_linked: it.match.status, said: it.fabric ?? "", ...(it.match.colours?.length ? { colours: cap(it.match.colours, 8).map((c) => c.text) } : {}), ...(it.match.systems?.length ? { systems: cap(it.match.systems, 6).map((x) => x.label) } : {}) });
      }
      if (!size && p.width && p.height) size = { w: p.width, h: p.height };
    }
    const out: CatalogFacts = {};
    if (cards.length) out.blind_cards = cap(cards, 12);
    // the light trigger: the request talks about blinds / fabric / mounting / control / colour, or names a fabric code beside a blind of the estimate
    if (mentionsBlinds(text) || (cards.length > 0 && latinRuns(text).length > 0)) {
      const rows = o.rows ?? await catalogRows();
      for (const [re, kd] of KIND_WORDS) if (re.test(text)) kinds.add(kd);
      const named = KIND_WORDS.filter(([re]) => re.test(text)).map(([, kd]) => kd);
      const kindList: BlindType[] = named.length ? named : kinds.size ? [...kinds] : ["other"];
      const search = async (q: string) => catalogCandidates(rows, q, { kinds: kindList, size, rules, priceFn: o.priceFn });
      let r = await search(text);
      if (!r.candidates.length && latinRuns(text).length === 0) for (const h of [...(o.history ?? [])].reverse().slice(0, 2)) { if (latinRuns(h).length) { r = await search(h); if (r.candidates.length) break; } }
      if (r.candidates.length) out.catalog_candidates = r.candidates;
      if (r.notInCatalog.length || !r.candidates.length) out.catalog_search = { found: r.candidates.length, ...(r.notInCatalog.length ? { not_in_catalog_words: r.notInCatalog } : {}), kinds: kindList };
    }
    return capFacts(out);
  } catch (err) {
    console.error("[estimate-assistant] catalog facts", (err as Error).message);
    return {};
  }
}

