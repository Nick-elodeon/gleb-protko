/**
 * ANWIS (Poland) — the third supplier, priced from its public price list (PDF, edition 2/2026, EUR net «suggested purchase prices»).
 * The partner portal (Infor CPQ) logs in through Infor OS SSO and cannot be used by a server, so the whole price list was extracted
 * into `pricelist-2026-2.json` by `scripts/anwis/extract.py` (report: docs/suppliers/anwis-extract.md) and is read from the repo.
 *
 * Pure (no DB): catalog (one product per price-list section with a matrix), the dialog's fields (variant, fabric / price group, extras)
 * and the price: matrix cell of the NEXT listed size (price list rule 6: 510 × 1290 mm is charged as 600 × 1300 mm), plus the chosen
 * extras. Above the largest listed size or a «not produced» (empty) cell → not allowed. Sizes in millimetres, money in cents.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ProductView, UiField, UiOption } from "../types";
import { t } from "@/i18n";

export type Grid = { ws: number[]; hs: number[]; grid: (number | null)[][] };
export type AnwisExtra =
  | { id: string; kind: "fixed"; name: string; price: number; note?: string; page?: number }
  | { id: string; kind: "perUnit"; name: string; price: number; per: "m" | "m2"; note?: string; page?: number }
  | { id: string; kind: "percent"; name: string; percent: number; note?: string; page?: number }
  | { id: string; kind: "perWidth"; name: string; byWidth: Record<string, number>; page?: number }
  | { id: string; kind: "perHeight"; name: string; byHeight: Record<string, number>; variant?: string }
  | ({ id: string; kind: "grid"; name: string; variant?: string } & Grid);
export type AnwisSection = {
  id: string; name: string; family: string; control: string; pages: number[]; codes: string[];
  limits: { wMin?: number; wMax?: number; hMin?: number; hMax?: number };
  variants: { title: string; pages: number[]; groups: Record<string, Grid> }[];
  extras: AnwisExtra[];
  /** colour / slat code → price group printed on the section's own pages (horizontal blinds). */
  ownGroups: Record<string, string>;
  /** Fabric collection the section's price groups come from (roller, impresja, pleated, …); null = own table / pick the group. */
  collection: string | null;
};
export type AnwisPriceList = {
  supplier: "anwis"; edition: string; validFrom: string; url: string; currency: "EUR";
  pdf: { sha256: string; bytes: number; pages: number };
  sections: AnwisSection[];
  collections: Record<string, { name: string; pages: number[]; groups: Record<string, string> }>;
  accessories: ({ section: string; page: number; name: string } & ({ price: number; note?: string } | { byWidth: Record<string, number> } | { percent: number }))[];
  unparsed: { pages: number[]; section: string; what: string }[];
};

export const ANWIS_FILE = "src/lib/suppliers/anwis/pricelist-2026-2.json";
const g = globalThis as unknown as { __anwisList?: AnwisPriceList };

/** The price list in the repo (read once). Tests may pass their own. */
export function anwisList(): AnwisPriceList {
  if (!g.__anwisList) g.__anwisList = JSON.parse(readFileSync(path.join(process.cwd(), ANWIS_FILE), "utf8")) as AnwisPriceList;
  return g.__anwisList;
}
export const setAnwisListForTests = (l: AnwisPriceList | null) => { g.__anwisList = l ?? undefined; };

const FAMILY: Record<string, string> = {
  horizontal: "Horizontal blinds", roller: "Roller blinds", dn: "Day & Night (Impresja)", pleated: "Pleated blinds",
  vertical: "Vertical blinds", panel: "Panel track", roman: "Roman blinds", curtain: "Curtains",
};
/** «Price list sections» of general extras (motors, bottom bars, accessories) by product family. */
const ACCESSORY_FAMILIES: [RegExp, string[]][] = [
  [/^Comments and extra charges/i, ["roller"]],
  [/^Motorised blind systems for: RM/i, ["roller", "dn"]],
  [/^Motorised Blind Systems for pleated/i, ["pleated"]],
  [/^ACCESSORIES/i, ["pleated"]],
  [/^Motors and accessories for XL/i, ["pleated-xl"]],
];

export const productKey = (s: AnwisSection) => `a-${s.id}`;
export const sectionOf = (key: string, l: AnwisPriceList = anwisList()) => l.sections.find((s) => productKey(s) === key) ?? null;
const priced = (s: AnwisSection) => s.variants.some((v) => Object.keys(v.groups).length > 0);

/** The catalog of the dialog: every section with a price matrix; kind = product family, title = system (+ control). */
export function anwisProducts(l: AnwisPriceList = anwisList()): { key: string; kind: string; path: string[]; title: string }[] {
  return l.sections.filter(priced).map((s) => {
    const kind = FAMILY[s.family] ?? s.family;
    return { key: productKey(s), kind, path: [kind, s.name], title: s.name };
  });
}

/** All extras of a section: its own lines + the general ones of its family («Comments and extra charges», motors, accessories). */
export function extrasOf(s: AnwisSection, l: AnwisPriceList = anwisList()): AnwisExtra[] {
  const fam = s.collection === "pleated-xl" ? "pleated-xl" : s.family;
  const general: AnwisExtra[] = [];
  l.accessories.forEach((a, i) => {
    const hit = ACCESSORY_FAMILIES.find(([re]) => re.test(a.section));
    if (!hit || !hit[1].includes(fam)) return;
    const id = `g${i}`;
    if ("byWidth" in a) general.push({ id, kind: "perWidth", name: a.name, byWidth: a.byWidth, page: a.page });
    else if ("percent" in a) general.push({ id, kind: "percent", name: a.name, percent: a.percent, page: a.page });
    else general.push({ id, kind: "fixed", name: a.name, price: a.price, ...(a.note ? { note: a.note } : {}), page: a.page });
  });
  return [...s.extras, ...general];
}

/** Codes of the fabric / colour collection that fit the section's price groups. */
export function fabricsOf(s: AnwisSection, l: AnwisPriceList = anwisList()): Record<string, string> {
  const groups = new Set(s.variants.flatMap((v) => Object.keys(v.groups)));
  const src = Object.keys(s.ownGroups).length ? s.ownGroups : s.collection ? l.collections[s.collection]?.groups ?? {} : {};
  return Object.fromEntries(Object.entries(src).filter(([, gr]) => groups.has(gr)));
}

/** Price group of a fabric / colour code («A300» → «A/M»); null = not in this section's collection. */
export function groupOfFabric(s: AnwisSection, code: string, l: AnwisPriceList = anwisList()): string | null {
  const f = fabricsOf(s, l);
  const c = code.trim().toUpperCase().replace(/\*$/, "");
  return f[c] ?? null;
}

const groupLabel = (gr: string) => (gr === "" ? "—" : gr);
const eur = (v: number) => String(Math.round(v * 100) / 100).replace(".", ",");
function extraLabel(e: AnwisExtra): string {
  if (e.kind === "fixed") return `${e.name} (+${eur(e.price)} €)`;
  if (e.kind === "perUnit") return `${e.name} (+${eur(e.price)} €/${e.per === "m2" ? "m²" : "m"})`;
  if (e.kind === "percent") return `${e.name} (+${eur(e.percent)}%)`;
  return `${e.name} (${e.kind === "perWidth" ? t("suppliers.anwis.xWidth") : e.kind === "perHeight" ? t("suppliers.anwis.xHeight") : t("suppliers.anwis.xSize")})`;
}

/**
 * The dialog's view: «Вариант» (when the section has several tables), «Ткань / ценовая группа» (searchable: the price groups first,
 * then every fabric / colour code of the collection with its group), and one checkbox per extra (they change the price).
 * Sizes in millimetres.
 */
export function anwisView(key: string, l: AnwisPriceList = anwisList()): ProductView | null {
  const s = sectionOf(key, l);
  if (!s || !priced(s)) return null;
  const fields: UiField[] = [];
  if (s.variants.length > 1) {
    fields.push({ id: "variant", label: t("suppliers.anwis.variant"), kind: "select", required: true, price: true, options: s.variants.map((v, i) => ({ id: String(i), text: v.title, ...(i === 0 ? { def: true } : {}) })) });
  }
  const groups = [...new Set(s.variants.flatMap((v) => Object.keys(v.groups)))];
  if (groups.length > 1 || groups[0] !== "") {
    const opts: UiOption[] = groups.map((gr, i) => ({ id: `g:${gr}`, text: t("suppliers.anwis.group", { g: groupLabel(gr) }), group: gr, ...(i === 0 ? { def: true } : {}) }));
    for (const [code, gr] of Object.entries(fabricsOf(s, l)).sort(([a], [b]) => a.localeCompare(b))) opts.push({ id: `f:${code}`, text: code, group: gr });
    fields.push({ id: "fabric", label: t("suppliers.anwis.fabric"), kind: "colour", required: true, price: true, options: opts });
  }
  for (const e of extrasOf(s, l)) fields.push({ id: `x:${e.id}`, label: extraLabel(e), kind: "check", required: false, price: false, options: [] });
  const sizes = s.variants.flatMap((v) => Object.values(v.groups));
  const wMax = Math.max(...sizes.map((m) => m.ws[m.ws.length - 1])), hMax = Math.max(...sizes.map((m) => m.hs[m.hs.length - 1]));
  const L = s.limits ?? {};
  return {
    supplier: "anwis", key, title: s.name, path: [FAMILY[s.family] ?? s.family, s.name], unit: "mm", fields,
    limits: { wMin: L.wMin, wMax: L.wMax && L.wMax <= wMax ? L.wMax : wMax, hMin: L.hMin, hMax: L.hMax && L.hMax <= hMax ? L.hMax : hMax },
    syncedAt: null, snapshotAt: null,
  };
}

const EPS = 0.5;
/** Index of the next listed size ≥ x (the price list's rounding up); -1 = above the largest. */
export const roundUpIndex = (xs: number[], x: number) => xs.findIndex((v) => v + EPS >= x);

/** One cell of a grid at a size rounded UP; undefined = above the grid, null = not produced. */
export function cellAt(m: Grid, wMm: number, hMm: number): number | null | undefined {
  const wi = roundUpIndex(m.ws, wMm), hi = roundUpIndex(m.hs, hMm);
  if (wi < 0 || hi < 0) return undefined;
  const v = m.grid[hi]?.[wi];
  return typeof v === "number" ? v : null;
}

function byKeyUp(map: Record<string, number>, x: number): number | null {
  const ks = Object.keys(map).map(Number).sort((a, b) => a - b);
  const i = roundUpIndex(ks, x);
  return i < 0 ? null : map[String(ks[i])] ?? null;
}

export type AnwisAnswer = {
  allowed: boolean;
  /** Price-list price (EUR cents, before the buyer's discount) of the blind with the chosen extras. */
  list: number | null;
  base: number | null;
  extras: { id: string; name: string; cents: number }[];
  group: string | null;
  /** The size charged (the next listed size). */
  charged: { w: number; h: number } | null;
  /** Why not allowed: «above» the largest listed size, «notProduced» (empty cell), «group» not in this table, «unknown». */
  why?: "above" | "notProduced" | "group" | "unknown";
  /** Chosen extras that have no price at this size (shown, not added). */
  skipped: string[];
};

/** The group of a choice set: a fabric code («f:A300») → its group; «g:B» → B; nothing → the first group of the variant. */
export function groupOfChoices(s: AnwisSection, choices: Record<string, string>, variant: number, l: AnwisPriceList = anwisList()): string | null {
  const v = s.variants[variant] ?? s.variants[0];
  const f = choices.fabric ?? "";
  if (f.startsWith("g:")) return f.slice(2);
  if (f.startsWith("f:")) return groupOfFabric(s, f.slice(2), l);
  return Object.keys(v.groups)[0] ?? null;
}

/** The price-list price of a section at a size (mm) with the chosen fabric / group, variant and extras. */
export function anwisListPrice(key: string, choices: Record<string, string>, wMm: number, hMm: number, l: AnwisPriceList = anwisList()): AnwisAnswer {
  const no = (why: AnwisAnswer["why"], group: string | null = null): AnwisAnswer => ({ allowed: false, list: null, base: null, extras: [], group, charged: null, why, skipped: [] });
  const s = sectionOf(key, l);
  if (!s || !priced(s)) return no("unknown");
  const vi = Math.max(0, Math.min(s.variants.length - 1, Number(choices.variant ?? 0) || 0));
  const v = s.variants[vi];
  const group = groupOfChoices(s, choices, vi, l);
  if (group === null || !v.groups[group]) return no("group", group);
  const m = v.groups[group];
  const cell = cellAt(m, wMm, hMm);
  if (cell === undefined) return no("above", group);
  if (cell === null) return no("notProduced", group);
  const charged = { w: m.ws[roundUpIndex(m.ws, wMm)], h: m.hs[roundUpIndex(m.hs, hMm)] };
  const base = Math.round(cell * 100);
  const extras: AnwisAnswer["extras"] = [];
  const skipped: string[] = [];
  for (const e of extrasOf(s, l)) {
    if (choices[`x:${e.id}`] !== "true") continue;
    let eurV: number | null = null;
    if (e.kind === "fixed") eurV = e.price;
    else if (e.kind === "perUnit") eurV = e.per === "m2" ? e.price * (charged.w / 1000) * (charged.h / 1000) : e.price * (charged.w / 1000);
    else if (e.kind === "percent") eurV = (cell * e.percent) / 100;
    else if (e.kind === "perWidth") eurV = byKeyUp(e.byWidth, wMm);
    else if (e.kind === "perHeight") eurV = byKeyUp(e.byHeight, hMm);
    else { const c = cellAt(e, e.ws.length === 1 ? e.ws[0] : wMm, hMm); eurV = typeof c === "number" ? c : null; }
    if (eurV === null) { skipped.push(e.name); continue; }
    extras.push({ id: e.id, name: e.name, cents: Math.round(eurV * 100) });
  }
  return { allowed: true, list: base + extras.reduce((a, x) => a + x.cents, 0), base, extras, group, charged, skipped };
}

export { ANWIS_FEE_NAME, DEFAULT_ANWIS_RULES, anwisFx, anwisPurchase, anwisRulesOf, anwisSell, syncAnwisTransport, type AnwisRules } from "./formula";
