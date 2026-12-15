/**
 * Snapshot prices: a crawl of both portals made in the owner's browser, imported by `scripts/import-supplier-snapshot.ts` into
 * supplier_products.snapshot. Used ONLY when the live price is unavailable, always marked «по снимку от <дата>».
 *
 * Normalized form (what is stored): sizes in millimetres, prices in cents, grids [height index][width index]:
 *   { at, groups: { <g>: { ws, hs, grid?, list?, probes? } }, colourGroup: { <colour id>: <g> }, fabricGroup?: true,
 *     options: { <field / select>: { <option id>: <delta cents> } }, defaultGroup }
 * Lookup: the size is rounded UP to the next grid step (the supplier's prices step by 10 cm / 0.1 m); probes (sparse points) take the
 * smallest probe that covers the size. Outside the grid → unknown.
 */
import { fabricGroup } from "./dextera";

export type SnapGroup = { ws?: number[]; hs?: number[]; grid?: (number | null)[][]; list?: (number | null)[][]; probes?: [number, number, number | null, number | null][] };
export type Snapshot = {
  at: string;
  groups: Record<string, SnapGroup>;
  colourGroup?: Record<string, string>;
  options?: Record<string, Record<string, number>>;
  defaultGroup?: string;
  /** Dextera: the group is the fabric's bracket code; the fabric select's name. */
  fabricSelect?: string;
};

const EPS = 0.5; // mm

function cell(g: SnapGroup, wMm: number, hMm: number, which: "grid" | "list"): number | null | undefined {
  const grid = g[which];
  if (!grid || !g.ws?.length || !g.hs?.length) return undefined;
  const wi = g.ws.findIndex((w) => w + EPS >= wMm);
  const hi = g.hs.findIndex((h) => h + EPS >= hMm);
  if (wi < 0 || hi < 0) return null;
  const v = grid[hi]?.[wi];
  return typeof v === "number" && v > 0 ? v : null;
}

/** Base price (cents) of a group at a size: grid cell rounded up, else the smallest covering probe. null = outside / not allowed. */
export function groupPrice(g: SnapGroup, wMm: number, hMm: number): { purchase: number | null; list: number | null } {
  const p = cell(g, wMm, hMm, "grid");
  if (p !== undefined) return { purchase: p, list: cell(g, wMm, hMm, "list") ?? null };
  const best = (g.probes ?? []).filter(([w, h]) => w + EPS >= wMm && h + EPS >= hMm).sort((a, b) => a[0] * a[1] - b[0] * b[1])[0];
  return best ? { purchase: best[2] && best[2] > 0 ? best[2] : null, list: best[3] ?? null } : { purchase: null, list: null };
}

/** The group of a choice set: dborders by the chosen colour, Dextera by the chosen fabric's bracket code. */
export function groupOf(snap: Snapshot, choices: Record<string, string>, fabricText?: (id: string) => string | undefined): string | null {
  if (snap.fabricSelect) {
    const id = choices[snap.fabricSelect];
    const t = id && fabricText ? fabricText(id) : undefined;
    const g = t ? fabricGroup(t) : "";
    if (g && snap.groups[g]) return g;
  }
  if (snap.colourGroup) for (const v of Object.values(choices)) { const g = snap.colourGroup[v]; if (g && snap.groups[g]) return g; }
  return snap.defaultGroup && snap.groups[snap.defaultGroup] ? snap.defaultGroup : Object.keys(snap.groups)[0] ?? null;
}

/** Snapshot price of a choice set at a size: group base + option surcharges. */
export function snapshotPrice(snap: Snapshot, choices: Record<string, string>, wMm: number, hMm: number, fabricText?: (id: string) => string | undefined): { purchase: number | null; list: number | null; group: string | null } {
  const g = groupOf(snap, choices, fabricText);
  if (!g) return { purchase: null, list: null, group: null };
  const base = groupPrice(snap.groups[g], wMm, hMm);
  if (base.purchase === null) return { ...base, group: g };
  let add = 0;
  for (const [f, v] of Object.entries(choices)) add += snap.options?.[f]?.[v] ?? 0;
  return { purchase: base.purchase + add, list: base.list, group: g };
}

// ------------------------------------------------------------------ import (raw crawl → normalized)

type Raw = Record<string, unknown>;
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const numOr = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : typeof x === "string" && x.trim() && Number.isFinite(Number(x)) ? Number(x) : null);
const idOf = (x: unknown): number | null => (x && typeof x === "object" ? numOr((x as Raw).id) : numOr(x));
const textOf = (x: unknown): string => (x && typeof x === "object" ? String((x as Raw).text ?? (x as Raw).t ?? (x as Raw).name ?? "") : "");

/** A grid in the crawl's units → cents [h][w]; accepts [h][w] or [w][h] (by its dimensions). */
function gridOf(raw: unknown, ws: number[], hs: number[]): (number | null)[][] | undefined {
  const g = arr(raw).map((r) => arr(r).map((v) => { const n = numOr(v); return n !== null && n > 0 ? Math.round(n * 100) : null; }));
  if (!g.length) return undefined;
  if (g.length === hs.length && (g[0]?.length ?? 0) === ws.length) return g;
  if (g.length === ws.length && (g[0]?.length ?? 0) === hs.length) return hs.map((_, hi) => ws.map((__, wi) => g[wi][hi]));
  return g;
}

/** dborders product of the crawl → { key, ids, path, config fields, snapshot }. Sizes in cm. */
/** A crawl field `{id, name, type, req, opts:[{id, t, d}]}` (14.12) or a portal field as is → ZField. */
function zFieldOf(f: unknown): Raw {
  const x = (f ?? {}) as Raw;
  if (x.fieldId !== undefined) return x;
  const opts = arr(x.opts ?? x.options).map((o) => { const y = o as Raw; return { id: Number(y.id), text: String(y.t ?? y.text ?? ""), isDefault: !!(y.d ?? y.isDefault), visible: true }; });
  return { fieldId: Number(x.id), fieldName: String(x.name ?? ""), type: String(x.type ?? "Text"), isRequired: x.req === true || x.req === "true", visible: true, options: opts };
}

export function normalizeZaluzi(p: Raw, at: string) {
  const t = (p.t ?? {}) as Raw;
  const ids = { rwg: idOf(t.rwg) ?? 0, swg: idOf(t.swg) ?? 0, type: idOf(t.type) ?? 0, subtype: idOf(t.sub ?? t.subtype) ?? 0 };
  const names = [textOf(t.rwg) || String(t.rwgT ?? t.rwgText ?? t.rwgName ?? ""), textOf(t.swg) || String(t.swgT ?? t.swgText ?? t.swgName ?? ""), textOf(t.type) || String(t.typeT ?? t.typeText ?? t.typeName ?? ""), textOf(t.sub ?? t.subtype) || String(t.subT ?? t.subText ?? t.subName ?? "")];
  const cm = (x: unknown) => arr(x).map((v) => Math.round((numOr(v) ?? 0) * 10));
  const colourGroup: Record<string, string> = {};
  for (const c of arr(p.colors)) { const o = c as Raw; if (o.id !== undefined && o.g !== undefined && o.g !== null) colourGroup[String(o.id)] = String(o.g); }
  const groups: Record<string, SnapGroup> = {};
  for (const [g, v] of Object.entries((p.groups ?? {}) as Record<string, Raw>)) {
    const ws = cm(v.ws ?? p.ws), hs = cm(v.hs ?? p.hs);
    for (const c of arr(v.colors)) colourGroup[String(idOf(c) ?? c)] ??= g;
    groups[g] = { ws, hs, grid: gridOf(v.grid, ws, hs) };
  }
  const options: Record<string, Record<string, number>> = {};
  const priceFields = new Set<number>();
  for (const o of arr(p.options)) {
    const x = o as Raw;
    const f = String(x.f), d = numOr(x.d1) ?? numOr(x.d2) ?? 0;
    if (Math.abs(d) >= 0.005) { (options[f] ??= {})[String(x.o)] = Math.round(d * 100); priceFields.add(Number(x.f)); }
  }
  const colors = arr(p.colors).map((c) => ({ id: Number((c as Raw).id), text: String((c as Raw).t ?? (c as Raw).text ?? ""), ...((c as Raw).g !== undefined ? { g: String((c as Raw).g) } : {}) }));
  const snapshot: Snapshot = { at, groups, colourGroup, options, defaultGroup: Object.keys(groups)[0] };
  return {
    key: `${ids.rwg}-${ids.swg}-${ids.type}-${ids.subtype}`, kind: names[0], path: names.filter(Boolean), title: names.slice(1).filter(Boolean).join(" · "),
    configurationId: numOr(p.cfgId), fields: arr(p.fields).map(zFieldOf), colors, priceFields: [...priceFields], ids, snapshot,
  };
}

/** Dextera product of the crawl → { key, config, snapshot }. Sizes in metres. */
export function normalizeDextera(p: Raw, at: string) {
  const mm = (x: unknown) => arr(x).map((v) => Math.round((numOr(v) ?? 0) * 1000));
  const groups: Record<string, SnapGroup> = {};
  const colourGroup: Record<string, string> = {};
  for (const [code, v] of Object.entries((p.groups ?? {}) as Record<string, Raw>)) {
    for (const f of arr(v.fabrics)) { const a = arr(f); if (a[0] !== undefined) colourGroup[String(a[0])] = code; }
    const ws = mm(v.ws ?? p.ws), hs = mm(v.hs ?? p.hs);
    const probes = arr(v.probes).map((q) => { const a = arr(q); return [Math.round((numOr(a[0]) ?? 0) * 1000), Math.round((numOr(a[1]) ?? 0) * 1000), numOr(a[2]) !== null ? Math.round(numOr(a[2])! * 100) : null, numOr(a[3]) !== null ? Math.round(numOr(a[3])! * 100) : null] as [number, number, number | null, number | null]; });
    groups[code] = { ws, hs, ...(v.grid ? { grid: gridOf(v.grid, ws, hs) } : {}), ...(v.list ? { list: gridOf(v.list, ws, hs) } : {}), ...(probes.length ? { probes } : {}) };
  }
  const options: Record<string, Record<string, number>> = {};
  const priceSelects = new Set<string>();
  for (const o of arr(p.options)) {
    const x = o as Raw;
    const d = numOr(x.p) ?? 0;
    if (Math.abs(d) >= 0.005) { (options[String(x.s)] ??= {})[String(x.o)] = Math.round(d * 100); priceSelects.add(String(x.s)); }
  }
  const sels = arr(p.sels) as Raw[];
  const fabricSel = sels.find((s) => /fabric|material|audin/i.test(String(s.label ?? s.l ?? "")))?.name;
  const tmpl = numOr(p.tmpl) ?? 0;
  const snapshot: Snapshot = { at, groups, colourGroup, options, defaultGroup: Object.keys(groups)[0], fabricSelect: typeof fabricSel === "string" ? fabricSel : undefined };
  return {
    key: `t${tmpl}`, url: String(p.url ?? ""), title: String(p.title ?? ""), tmpl, pid: numOr(p.pid) ?? 0, meas: p.meas, measSel: p.measSel, sels, limits: p.limits,
    priceSelects: [...priceSelects], snapshot,
  };
}
