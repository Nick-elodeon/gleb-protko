/**
 * A blind said in words («жалюзи плиссе, ткань simple charcoal», «рулонные Munchen BO grey», «plisē audums Eris 101») → the
 * supplier products that make it (owner 15.12, смета №433: «жалюзи плиссе это от поставщика жалюзи лв … у тебя должен был быть
 * весь каталог»). Pure: works on catalog rows of ANY supplier (supplier_products: path, config, snapshot) through `productView`, so a
 * new supplier is just one more catalog source.
 *
 *  1. products of the blind's kind (by path / category: «Штора плиссе», «Blinds, Pleated», «Рольштора Duolight»…), never fabric
 *     by the metre, rails or accessories;
 *  2. the named fabric / colour in their colour lists, fuzzy: case, punctuation and stock tails «[59.18 m2]» ignored, a code in
 *     brackets «(260MM0120)» kept, numbers optional («simple charcoal» → «SIMPLE 162 charcoal»; «SIMPLE PEARL 262 charcoal» is a
 *     weaker match: more words the text did not say). Words of the text that name a system («Vegas PV2», «Cosiflor») pick it;
 *  3. the default system: the one the text named → HomeStory's usual one (sheet history) → the cheapest of the snapshot at the size.
 */
import type { SupplierProduct } from "@/lib/db/schema/suppliers";
import type { BlindType } from "../estimates/smart/types";
import { productView } from "./catalog";
import { blindKindOfProduct } from "./line";
import { snapshotPrice, type Snapshot } from "./snapshot";
import type { UiOption } from "./types";

export type CatalogRow = Pick<SupplierProduct, "supplier" | "key" | "kind" | "path" | "title" | "config"> & { snapshot?: unknown; snapshotAt?: Date | null; syncedAt?: Date | null };

/**
 * HomeStory's usual system per blind kind (Tame.xlsx, 301 sheets): plisse lines name «Vegas» in 3 sheets (357, 282, 273) and their
 * fabrics (Eris, Opal, Simple, Sona, Somnio, Plain pearl, Cara) are ZALUZI.LV's in 20 of 24 plisse sheets; Cosiflor only with
 * Dextera codes (2 sheets). Vegas PV1 is the simple standard (one fixed top profile), PV2 the two-way one. Other kinds have no
 * system the sheets agree on → the cheapest by the snapshot.
 */
export const USUAL_SYSTEM: Partial<Record<BlindType, { supplier: string; title: RegExp }[]>> = {
  plise: [{ supplier: "zaluzi", title: /^vegas\s*·\s*pv1$/iu }],
};

/** Kinds that answer a request of a kind (roller ↔ cassette roller are the same request in words). */
const KINDS: Partial<Record<BlindType, BlindType[]>> = { rullo: ["rullo", "kasete"], kasete: ["kasete", "rullo"] };

export type ColourHit = { fieldId: string; id: string; text: string; parent?: { field: string; value: string } };
export type BlindCandidate = {
  supplier: string; key: string; title: string; path: string[]; kind: BlindType;
  colour: ColourHit;
  /** Words the colour has that the text did not say (fewer = closer). */
  extra: number;
  /** Snapshot purchase at the size, cents (ordering only); null = unknown. */
  est: number | null;
  /** The text named this system. */
  named: boolean;
  usual: boolean;
};
export type BlindMatch = {
  query: string;
  /** ok — a product with the colour; no_fabric — the text names no fabric / colour; not_found — no product of the kind has it;
   *  no_products — no catalog product of this kind at all. */
  status: "ok" | "no_fabric" | "not_found" | "no_products";
  chosen: BlindCandidate | null;
  /** Colours that match the words, closest first (the chosen one first). */
  colours: { id: string; text: string }[];
  /** Systems that have the chosen colour: the chosen one first, then by price. */
  systems: BlindCandidate[];
};

/** «SIMPLE 162 charcoal [59.18 m2]» → «SIMPLE 162 charcoal» (stock / group tails off). */
export const colourLabel = (s: string) => s.replace(/\s*\[[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
export const tokens = (s: string) => colourLabel(s).toLowerCase().replace(/ё/g, "е").split(/[^\p{L}\d]+/u).filter(Boolean);
export const isNum = (t: string) => /^\d+$/.test(t);
/** A said word matches a word of the catalog: equal, or a prefix of 4+ letters («charc» → «charcoal»), numbers exactly. */
export const same = (said: string, cat: string) => said === cat || (!isNum(said) && !isNum(cat) && said.length >= 4 && cat.startsWith(said));

/** Words that say what the text is, not which colour («ткань», «цвет», «audums», «blinds»). */
export const NOISE = new Set(["ткань", "ткани", "тканью", "цвет", "цвета", "цветом", "материал", "audums", "auduma", "audumu", "krāsa", "krāsā", "fabric", "colour", "color", "жалюзи", "плиссе", "плисе", "рулонные", "žalūzijas", "žalūzija", "plisē", "plise", "plisse", "rullo", "и", "с", "в", "un", "ar"]);

export function colourHits(row: CatalogRow): ColourHit[] {
  const v = productView(row as SupplierProduct);
  const out: ColourHit[] = [];
  const seen = new Set<string>();
  for (const f of v.fields) {
    if (f.kind !== "colour") continue;
    const lists: [string | null, UiOption[]][] = f.byParent ? Object.entries(f.byParent) : [[null, f.options]];
    // a list keyed by the real «выполнение» option first; «*» (any) only for colours no keyed list has
    lists.sort((a, b) => (a[0] === "*" ? 1 : 0) - (b[0] === "*" ? 1 : 0));
    for (const [parent, opts] of lists) for (const o of opts) {
      if (seen.has(o.id)) continue;
      seen.add(o.id);
      out.push({ fieldId: f.id, id: o.id, text: o.text, ...(f.parent && parent && parent !== "*" ? { parent: { field: f.parent, value: parent } } : {}) });
    }
  }
  return out;
}

/** The choices a candidate is priced with: the colour (always — never a price without the colour) and its «выполнение». */
export function choicesOf(c: Pick<BlindCandidate, "colour">): Record<string, string> {
  return { ...(c.colour.parent ? { [c.colour.parent.field]: c.colour.parent.value } : {}), [c.colour.fieldId]: c.colour.id };
}

function estimate(row: CatalogRow, c: ColourHit, wM: number | null, hM: number | null): number | null {
  const snap = row.snapshot as Snapshot | null | undefined;
  if (!snap?.groups) return null;
  const cfg = row.config as { selects?: { name: string; options: { id: string; text: string }[] }[]; fabricSelect?: string | null };
  const fabricText = (id: string) => cfg.selects?.find((s) => s.name === cfg.fabricSelect)?.options.find((o) => o.id === id)?.text;
  const mm = (m: number | null, unit: number) => Math.round((m ?? 1) * unit);
  // dborders grids are in mm of cm-steps, Dextera in mm too (normalized on import)
  const r = snapshotPrice(snap, { [c.fieldId]: c.id, ...(c.parent ? { [c.parent.field]: c.parent.value } : {}) }, mm(wM, 1000), mm(hM, 1000), fabricText);
  return r.purchase;
}

/**
 * The supplier products for a blind said in words. `query` — everything the text said about it after the blind word (fabric,
 * colour, maybe the system); `prefer` — «<supplier>:<key>» chosen by the person; `size` — the window (metres) to order systems by price.
 */
export function matchBlind(rows: readonly CatalogRow[], kind: BlindType, query: string, opts: { prefer?: string | null; w?: number | null; h?: number | null } = {}): BlindMatch {
  const want = kind === "other" ? null : KINDS[kind] ?? [kind];
  const products = rows.map((r) => ({ r, k: blindKindOfProduct(r) })).filter((x): x is { r: CatalogRow; k: BlindType } => x.k !== null && (!want || want.includes(x.k)));
  const base: BlindMatch = { query, status: "no_products", chosen: null, colours: [], systems: [] };
  if (!products.length) return base;
  const said = tokens(query).filter((t) => !NOISE.has(t));
  if (!said.length) return { ...base, status: "no_fabric" };
  const hits = products.map((p) => ({ ...p, colours: colourHits(p.r).map((c) => ({ c, t: tokens(c.text) })), titleWords: tokens([...p.r.path.slice(1), p.r.title].join(" ")) }));
  // a said word is a colour word when some colour has it, else a system word when some product title has it, else ignored
  const colourWords = said.filter((w) => hits.some((h) => h.colours.some((c) => c.t.some((t) => same(w, t)))));
  const systemWords = said.filter((w) => !colourWords.includes(w) && hits.some((h) => h.titleWords.some((t) => same(w, t))));
  if (!colourWords.length) return { ...base, status: systemWords.length ? "no_fabric" : "not_found" };
  const cands: BlindCandidate[] = [];
  for (const h of hits) {
    const named = systemWords.length > 0 && systemWords.every((w) => h.titleWords.some((t) => same(w, t)));
    const usual = (USUAL_SYSTEM[h.k] ?? []).some((u) => u.supplier === h.r.supplier && u.title.test(h.r.title));
    for (const { c, t: ct } of h.colours) {
      if (!colourWords.every((w) => ct.some((t) => same(w, t)))) continue;
      const left = ct.filter((t) => !colourWords.some((w) => same(w, t)));
      // a word the text did not say weighs 2, a number 1 («162» is often left out, «pearl» changes the fabric)
      const extra = left.reduce((s, t) => s + (isNum(t) ? 1 : 2), 0);
      cands.push({ supplier: h.r.supplier, key: h.r.key, title: h.r.title, path: h.r.path, kind: h.k, colour: c, extra, est: estimate(h.r, c, opts.w ?? null, opts.h ?? null), named, usual });
    }
  }
  if (!cands.length) return { ...base, status: "not_found" };
  // colours by closeness (one entry per colour text, across suppliers)
  const byText = new Map<string, BlindCandidate>();
  for (const c of [...cands].sort((a, b) => a.extra - b.extra || colourLabel(a.colour.text).localeCompare(colourLabel(b.colour.text)))) {
    const k = colourLabel(c.colour.text).toLowerCase();
    if (!byText.has(k)) byText.set(k, c);
  }
  const colours = [...byText.values()].map((c) => ({ id: c.colour.id, text: colourLabel(c.colour.text) }));
  const best = colourLabel([...byText.values()][0].colour.text).toLowerCase();
  const rank = (c: BlindCandidate) => [opts.prefer && `${c.supplier}:${c.key}` === opts.prefer ? 0 : 1, c.named ? 0 : 1, c.usual ? 0 : 1, c.est ?? Number.MAX_SAFE_INTEGER];
  const cmp = (a: BlindCandidate, b: BlindCandidate) => { const x = rank(a), y = rank(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return a.title.localeCompare(b.title); };
  const systems = cands.filter((c) => colourLabel(c.colour.text).toLowerCase() === best).sort(cmp);
  // the person's choice of system wins even when it is not the closest colour's (that colour may be named differently there)
  const preferred = opts.prefer ? cands.filter((c) => `${c.supplier}:${c.key}` === opts.prefer).sort((a, b) => a.extra - b.extra)[0] : undefined;
  const chosen = preferred ?? systems[0];
  return { query, status: "ok", chosen, colours, systems: preferred && !systems.includes(preferred) ? [preferred, ...systems] : systems };
}
