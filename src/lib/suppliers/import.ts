/**
 * Import of a snapshot crawl (`scripts/import-supplier-snapshot.ts <file>`): both portals crawled in the owner's browser.
 * Accepted shapes: `{ at?, zaluzi: [...] | { at?, products }, dextera: [...] | { at?, products } }`, or `{ supplier, at?, products }`
 * (products as an array or an object of products). Each product gets its snapshot (fallback prices, «по снимку от <дата>»), its
 * configuration when the nightly sync has none yet, and a reference point per colour / fabric group for the price watch.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { SupplierId } from "@/lib/db/schema/suppliers";
import { fabricGroup, isFabricSelect } from "./dextera";
import { watchLabel } from "./price";
import { normalizeDextera, normalizeZaluzi, type Snapshot } from "./snapshot";
import type { DConfig, DSelect, ZConfig, ZField } from "./types";

type Raw = Record<string, unknown>;
const list = (x: unknown): Raw[] => (Array.isArray(x) ? x as Raw[] : x && typeof x === "object" ? Object.values(x as Raw).filter((v) => v && typeof v === "object") as Raw[] : []);

function sections(json: Raw): { supplier: SupplierId; at: string; products: Raw[] }[] {
  const at0 = String(json.at ?? json.takenAt ?? json.crawledAt ?? json.date ?? new Date().toISOString());
  const out: { supplier: SupplierId; at: string; products: Raw[] }[] = [];
  const take = (s: SupplierId, v: unknown) => {
    if (!v) return;
    const sec = (!Array.isArray(v) && typeof v === "object" && "products" in (v as Raw)) ? v as Raw : { products: v };
    out.push({ supplier: s, at: String(sec.at ?? sec.crawledAt ?? at0), products: list(sec.products) });
  };
  if (json.supplier === "zaluzi" || json.supplier === "dborders") take("zaluzi", json);
  else if (json.supplier === "dextera") take("dextera", json);
  take("zaluzi", json.zaluzi ?? json.dborders);
  take("dextera", json.dextera);
  return out;
}

const pair = (x: unknown): [number, number] | null => {
  if (Array.isArray(x) && x.length >= 2) return [Number(x[0]), Number(x[1])];
  if (x && typeof x === "object") { const o = x as Raw; const w = Number(o.w ?? o.width), h = Number(o.h ?? o.height); return Number.isFinite(w) && Number.isFinite(h) ? [w, h] : null; }
  return null;
};

/** A dborders product of a crawl → its catalog row (key, path, configuration as the dialog reads it, snapshot). Pure. */
export function zaluziRow(raw: Raw, at: string) {
  const n = normalizeZaluzi(raw, at);
  if (n.key === "0-0-0-0") return null;
  const fields = n.fields as ZField[];
  // the crawl took the colours of the default «выполнение»: key them by that option (the dialog looks colours up by it), «*» = any
  const fulId = (raw.fulfillment as Raw | undefined)?.id;
  const colors: Record<string, { id: number; text: string; g?: string }[]> = n.colors.length ? { "*": n.colors, ...(fulId !== undefined && fulId !== null ? { [String(fulId)]: n.colors } : {}) } : {};
  const config: ZConfig = { configurationId: n.configurationId ?? 0, fields, colors, priceFields: n.priceFields, ids: n.ids };
  return { n, fields, colors, config, row: { supplier: "zaluzi" as const, key: n.key, kind: n.kind, path: n.path, title: n.title, config: config as unknown as Record<string, unknown>, snapshot: n.snapshot } };
}

/** A Dextera product of a crawl → its catalog row (measures, selects with the fabric select, limits, snapshot). Pure. */
export function dexteraRow(raw: Raw, at: string) {
  const n = normalizeDextera(raw, at);
  if (!n.tmpl) return null;
  const measures = (Array.isArray(n.meas) ? n.meas : []).map((m: unknown) => {
    const o = (m ?? {}) as Raw;
    return { name: String(o.name ?? o.n ?? ""), id: String(o.id ?? o.v ?? o.value ?? ""), variable: String(o.variable ?? o.var ?? o.value_name ?? ""), attributeId: o.attributeId !== undefined || o.attribute_id !== undefined ? String(o.attributeId ?? o.attribute_id) : null };
  });
  const selects: DSelect[] = n.sels.map((s) => ({
    name: String(s.name ?? s.n ?? ""), attributeId: String(s.attributeId ?? s.attribute_id ?? s.attr ?? s.a ?? ""), label: String(s.label ?? s.l ?? s.name ?? ""),
    // the 14.12 crawl keeps options as `opts: [{v, t}]` and the default as `def`
    options: (Array.isArray(s.options ?? s.o ?? s.opts) ? (s.options ?? s.o ?? s.opts) as unknown[] : []).map((o) => (Array.isArray(o) ? { id: String(o[0]), text: String(o[1] ?? "") } : { id: String((o as Raw).id ?? (o as Raw).v), text: String((o as Raw).text ?? (o as Raw).t ?? ""), ...((o as Raw).selected || (s.def !== undefined && String(s.def) === String((o as Raw).id ?? (o as Raw).v)) ? { selected: true } : {}) })),
  }));
  // the fabric select's options: the snapshot fabrics when the crawl kept them per group only
  const fab = selects.find(isFabricSelect) ?? selects.find((s) => s.name === n.snapshot.fabricSelect);
  if (fab && !fab.options.length) for (const grp of Object.values((raw.groups ?? {}) as Record<string, Raw>)) for (const f of (Array.isArray(grp.fabrics) ? grp.fabrics : []) as unknown[][]) fab.options.push({ id: String(f[0]), text: String(f[1] ?? "") });
  if (fab) n.snapshot.fabricSelect = fab.name;
  const cat = (String(raw.category ?? raw.cat ?? "")) || n.title.split(",")[0].trim();
  const config: DConfig = { url: n.url, tmpl: n.tmpl, pid: n.pid, measures, selects, fabricSelect: fab?.name ?? null, ...(n.limits ? { limits: n.limits as DConfig["limits"] } : {}), priceSelects: n.priceSelects };
  return { n, fab, cat, config, row: { supplier: "dextera" as const, key: n.key, kind: cat, path: [cat, n.title].filter(Boolean), title: n.title, config: config as unknown as Record<string, unknown>, snapshot: n.snapshot } };
}

export type ImportReport = { supplier: SupplierId; products: number; watch: number; at: string }[];

async function upsert(s: SupplierId, key: string, v: { kind: string; path: string[]; title: string; config: Record<string, unknown>; snapshot: Snapshot; at: Date }, mergeConfig: (old: Record<string, unknown>) => Record<string, unknown>) {
  const P = schema.supplierProducts;
  const [cur] = await db().select().from(P).where(and(eq(P.supplier, s), eq(P.key, key)));
  if (cur) {
    const has = Object.keys(cur.config ?? {}).length > 0;
    // a product the live catalog has not synced yet takes the snapshot's configuration as is (an earlier import may have left it unusable)
    await db().update(P).set({ snapshot: v.snapshot as unknown as Record<string, unknown>, snapshotAt: v.at, config: has && cur.syncedAt ? mergeConfig(cur.config) : v.config, ...(cur.title && cur.kind ? {} : { title: cur.title || v.title, path: cur.title ? cur.path : v.path, kind: cur.kind || v.kind }), updatedAt: new Date() }).where(eq(P.id, cur.id));
  } else {
    await db().insert(P).values({ supplier: s, key, kind: v.kind, path: v.path, title: v.title, config: v.config, snapshot: v.snapshot as unknown as Record<string, unknown>, snapshotAt: v.at });
  }
}

/** A reference point starts WITHOUT a price: a snapshot price is not a live one, the first live night stores the baseline silently. */
async function watchPoint(s: SupplierId, key: string, group: string, label: string, choices: Record<string, string>, wMm: number, hMm: number) {
  if (!wMm || !hMm) return false;
  const W = schema.supplierPriceWatch;
  const r = await db().insert(W).values({ supplier: s, productKey: key, groupKey: group, label, choices, wMm, hMm, lastCents: null, lastAt: null }).onConflictDoNothing().returning({ id: W.id });
  return r.length > 0;
}

export async function importSnapshot(json: Raw): Promise<ImportReport> {
  const report: ImportReport = [];
  for (const sec of sections(json)) {
    let products = 0, watch = 0;
    const at = new Date(sec.at);
    for (const raw of sec.products) {
      if (sec.supplier === "zaluzi") {
        const z = zaluziRow(raw, sec.at);
        if (!z) continue;
        const { n, fields, colors, config } = z;
        await upsert("zaluzi", n.key, { kind: n.kind, path: n.path, title: n.title, config: config as unknown as Record<string, unknown>, snapshot: n.snapshot, at }, (old) => {
          const o = old as unknown as ZConfig;
          const g = new Map(n.colors.filter((c) => c.g).map((c) => [c.id, c.g!]));
          const merged = Object.fromEntries(Object.entries(o.colors ?? {}).map(([k, v]) => [k, v.map((c) => (g.has(c.id) ? { ...c, g: g.get(c.id) } : c))]));
          return { ...o, colors: Object.keys(merged).length ? merged : colors, priceFields: n.priceFields } as unknown as Record<string, unknown>;
        });
        products++;
        // reference points: the representative colour of each group at the reference size
        const colourField = fields.find((f) => f.type === "Color");
        const ref = pair(raw.ref);
        for (const [g, grp] of Object.entries((raw.groups ?? {}) as Record<string, Raw>)) {
          const rep = grp.rep !== undefined ? String((grp.rep as Raw)?.id ?? grp.rep) : null;
          if (!ref) continue;
          const wMm = Math.round(ref[0] * 10), hMm = Math.round(ref[1] * 10);
          const choices: Record<string, string> = colourField && rep ? { [String(colourField.fieldId)]: rep } : {};
          if (await watchPoint("zaluzi", n.key, g, watchLabel({ supplier: "zaluzi", key: n.key, title: n.title, config: config as unknown as Record<string, unknown> }, choices, wMm, hMm), choices, wMm, hMm)) watch++;
        }
      } else {
        const d = dexteraRow(raw, sec.at);
        if (!d) continue;
        const { n, fab, cat, config } = d;
        await upsert("dextera", n.key, { kind: cat, path: [cat, n.title].filter(Boolean), title: n.title, config: config as unknown as Record<string, unknown>, snapshot: n.snapshot, at }, (old) => ({ ...old, priceSelects: n.priceSelects, ...(n.limits && !(old as Raw).limits ? { limits: n.limits } : {}) }));
        products++;
        const ref = pair(raw.ref);
        for (const [g, grp] of Object.entries((raw.groups ?? {}) as Record<string, Raw>)) {
          const fabrics = (Array.isArray(grp.fabrics) ? grp.fabrics : []) as unknown[][];
          const rep = grp.rep !== undefined ? String(Array.isArray(grp.rep) ? grp.rep[0] : grp.rep) : fabrics[0] ? String(fabrics[0][0]) : null;
          if (!ref || !rep || !fab) continue;
          const wMm = Math.round(ref[0] * 1000), hMm = Math.round(ref[1] * 1000);
          const choices = { [fab.name]: rep };
          if (await watchPoint("dextera", n.key, g || fabricGroup(String(fabrics[0]?.[1] ?? "")), watchLabel({ supplier: "dextera", key: n.key, title: n.title, config: config as unknown as Record<string, unknown> }, choices, wMm, hMm), choices, wMm, hMm)) watch++;
        }
      }
    }
    report.push({ supplier: sec.supplier, products, watch, at: sec.at });
  }
  return report;
}
