/**
 * Supplier catalogs (supplier_products): the nightly sync walks each supplier's product tree and stores every product's
 * configuration (dborders: fields, options, colours per fulfillment; Dextera: measures, option selects, fabrics). A product not
 * seen in a COMPLETE sync is marked removed (a partial sync never removes anything). `productView` turns a stored configuration into
 * the dialog's fields («Цена от поставщика»).
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { SupplierId, SupplierProduct } from "@/lib/db/schema/suppliers";
import { dextera, markResult, zaluzi } from "./accounts";
import { fabricGroup, isFabricSelect } from "./dextera";
import { defaultOption } from "./zaluzi";
import { SupplierError } from "./http";
import type { DConfig, ProductView, UiField, UiOption, ZConfig } from "./types";

const P = () => schema.supplierProducts;

export type SyncReport = { supplier: SupplierId; seen: number; added: number; removed: number; errors: number; complete: boolean; loginFailed?: boolean };

async function upsertProduct(s: SupplierId, key: string, v: { kind: string; path: string[]; title: string; config: Record<string, unknown> }): Promise<boolean> {
  const [cur] = await db().select({ id: P().id }).from(P()).where(and(eq(P().supplier, s), eq(P().key, key)));
  const now = new Date();
  if (cur) { await db().update(P()).set({ ...v, syncedAt: now, removedAt: null, updatedAt: now }).where(eq(P().id, cur.id)); return false; }
  await db().insert(P()).values({ supplier: s, key, ...v, syncedAt: now });
  return true;
}

async function markRemoved(s: SupplierId, seen: Set<string>): Promise<number> {
  const rows = await db().select({ id: P().id, key: P().key }).from(P()).where(and(eq(P().supplier, s), isNull(P().removedAt)));
  let n = 0;
  for (const r of rows) if (!seen.has(r.key) && r.key) { await db().update(P()).set({ removedAt: new Date(), updatedAt: new Date() }).where(eq(P().id, r.id)); n++; }
  return n;
}

async function subsOrNone(c: { subtypes: (a: number, b: number, t: number) => Promise<{ id: number; text: string }[]> }, rwg: number, swg: number, ty: number) {
  const subs = await c.subtypes(rwg, swg, ty);
  return subs.length ? subs : [{ id: 0, text: "" }];
}

export const zKey = (ids: ZConfig["ids"]) => `${ids.rwg}-${ids.swg}-${ids.type}-${ids.subtype}`;

/** dborders: rwg → swg → types → subtypes → configuration (+ colours of every visible fulfillment option). */
export async function syncZaluzi(): Promise<SyncReport> {
  const c = zaluzi();
  const rep: SyncReport = { supplier: "zaluzi", seen: 0, added: 0, removed: 0, errors: 0, complete: false };
  const seen = new Set<string>();
  let rwgs: { id: number; text: string }[];
  try { rwgs = await c.rwg(); await markResult("zaluzi", null); } catch (e) { const r = await markResult("zaluzi", e); return { ...rep, errors: 1, loginFailed: e instanceof SupplierError && (e.code === "auth" || e.code === "session") || r.newError }; }
  for (const rwg of rwgs) {
    try {
      for (const swg of await c.swg(rwg.id)) for (const ty of await c.types(rwg.id, swg.id)) for (const sub of await subsOrNone(c, rwg.id, swg.id, ty.id)) {
        // a type without subtypes is one product of its own (subtype 0 in the key, null to the portal) — 15.12 crawl
        const ids = { rwg: rwg.id, swg: swg.id, type: ty.id, subtype: sub.id };
        const key = zKey(ids);
        try {
          const cfg = await c.configuration(ids);
          const colors: ZConfig["colors"] = {};
          for (const f of cfg.fields.filter((x) => x.type === "Fulfillment" && x.visible !== false)) {
            for (const o of (f.options ?? []).filter((x) => x.visible !== false)) colors[String(o.id)] = (await c.colors(o.id, o.kpId ?? null)).map((x) => ({ id: x.id, text: x.text }));
          }
          const [old] = await db().select({ config: P().config }).from(P()).where(and(eq(P().supplier, "zaluzi"), eq(P().key, key)));
          const groups = colourGroupsOf(old?.config as Partial<ZConfig> | undefined);
          for (const list of Object.values(colors)) for (const x of list as { id: number; text: string; g?: string }[]) { const g = groups.get(x.id); if (g) x.g = g; }
          const config: ZConfig = { configurationId: cfg.configurationId, fields: cfg.fields, colors, ids, ...((old?.config as Partial<ZConfig> | undefined)?.priceFields ? { priceFields: (old!.config as Partial<ZConfig>).priceFields } : {}) };
          if (await upsertProduct("zaluzi", key, { kind: rwg.text, path: [rwg.text, swg.text, ty.text, sub.text], title: [swg.text, ty.text, sub.text].filter(Boolean).join(" · "), config: config as unknown as Record<string, unknown> })) rep.added++;
          seen.add(key); rep.seen++;
        } catch { rep.errors++; }
      }
    } catch { rep.errors++; }
  }
  rep.complete = rep.errors === 0 && rep.seen > 0;
  if (rep.complete) rep.removed = await markRemoved("zaluzi", seen);
  return rep;
}

function colourGroupsOf(cfg: Partial<ZConfig> | undefined): Map<number, string> {
  const m = new Map<number, string>();
  for (const list of Object.values(cfg?.colors ?? {})) for (const x of list) if (x.g) m.set(x.id, x.g);
  return m;
}

/** Dextera: categories → product pages → option selects (one adjust_selections call per product). */
export async function syncDextera(): Promise<SyncReport> {
  const c = dextera();
  const rep: SyncReport = { supplier: "dextera", seen: 0, added: 0, removed: 0, errors: 0, complete: false };
  const seen = new Set<string>();
  let cats: string[];
  try { cats = await c.categories(); await markResult("dextera", null); } catch (e) { const r = await markResult("dextera", e); return { ...rep, errors: 1, loginFailed: e instanceof SupplierError && (e.code === "auth" || e.code === "session") || r.newError }; }
  const done = new Set<string>();
  for (const cat of cats) {
    const catName = catTitle(cat);
    let urls: string[] = [];
    try { urls = await c.productsOf(cat); } catch { rep.errors++; continue; }
    for (const url of urls) {
      if (done.has(url)) continue;
      done.add(url);
      try {
        const p = await c.product(url);
        if (!Number.isFinite(p.tmpl) || !Number.isFinite(p.pid)) { rep.errors++; continue; }
        const selects = await c.options(p.tmpl, p.pid, p.measures.map((m) => m.id));
        const key = `t${p.tmpl}`;
        const [old] = await db().select({ config: P().config }).from(P()).where(and(eq(P().supplier, "dextera"), eq(P().key, key)));
        const prev = old?.config as Partial<DConfig> | undefined;
        const config: DConfig = { url, tmpl: p.tmpl, pid: p.pid, measures: p.measures, selects, fabricSelect: selects.find(isFabricSelect)?.name ?? null, ...(prev?.limits ? { limits: prev.limits } : {}), ...(prev?.priceSelects ? { priceSelects: prev.priceSelects } : {}) };
        if (await upsertProduct("dextera", key, { kind: catName, path: [catName, p.title], title: p.title, config: config as unknown as Record<string, unknown> })) rep.added++;
        seen.add(key); rep.seen++;
      } catch { rep.errors++; }
    }
  }
  rep.complete = rep.errors === 0 && rep.seen > 0;
  if (rep.complete) rep.removed = await markRemoved("dextera", seen);
  return rep;
}

/** «/en/shop/category/roller-blinds-day-night-36» → «Roller blinds day night». */
export const catTitle = (url: string) => {
  const slug = url.split("/").filter(Boolean).pop() ?? "";
  const t = slug.replace(/-\d+$/, "").replace(/-/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

// ------------------------------------------------------------------ the dialog's view

export type ProductListItem = { key: string; kind: string; path: string[]; title: string };

export async function listProducts(s: SupplierId): Promise<ProductListItem[]> {
  const rows = await db().select({ key: P().key, kind: P().kind, path: P().path, title: P().title }).from(P()).where(and(eq(P().supplier, s), isNull(P().removedAt)));
  return rows.sort((a, b) => a.path.join("/").localeCompare(b.path.join("/"), "ru"));
}

export async function productRow(s: SupplierId, key: string): Promise<SupplierProduct | null> {
  const [r] = await db().select().from(P()).where(and(eq(P().supplier, s), eq(P().key, key)));
  return r ?? null;
}

const opt = (id: unknown, text: string, extra: Partial<UiOption> = {}): UiOption => ({ id: String(id), text, ...extra });

export function productView(r: SupplierProduct): ProductView {
  const base = { supplier: r.supplier, key: r.key, title: r.title, path: r.path, syncedAt: r.syncedAt?.toISOString() ?? null, snapshotAt: r.snapshotAt?.toISOString() ?? null };
  if (r.supplier === "zaluzi") {
    const cfg = r.config as unknown as Partial<ZConfig>;
    const fields: UiField[] = [];
    const ful = (cfg.fields ?? []).find((f) => f.type === "Fulfillment");
    const priceSet = new Set(cfg.priceFields ?? []);
    for (const f of cfg.fields ?? []) {
      if (f.visible === false || f.fieldId === 1 || f.fieldId === 2) continue;
      const known = priceSet.size > 0;
      const price = f.type === "Fulfillment" || f.type === "Color" || (known ? priceSet.has(f.fieldId) : false);
      if (f.type === "Color") {
        const byParent: Record<string, UiOption[]> = {};
        for (const [k, list] of Object.entries(cfg.colors ?? {})) byParent[k] = list.map((x) => opt(x.id, x.text, x.g ? { group: x.g } : {}));
        fields.push({ id: String(f.fieldId), label: f.fieldName, kind: "colour", required: !!f.isRequired, price, options: [], ...(ful ? { parent: String(ful.fieldId) } : {}), byParent });
        continue;
      }
      const opts = (f.options ?? []).filter((o) => o.visible !== false);
      if (opts.length) {
        const d = defaultOption(f);
        fields.push({ id: String(f.fieldId), label: f.fieldName, kind: "select", required: !!f.isRequired || f.type === "Fulfillment", price, options: opts.map((o) => opt(o.id, o.text, { ...(o.isDefault || (d && d.id === o.id && (f.isRequired || f.type === "Fulfillment")) ? { def: true } : {}), kp: o.kpId === undefined || o.kpId === null ? null : String(o.kpId) })) });
      } else fields.push({ id: String(f.fieldId), label: f.fieldName, kind: f.type === "Checkbox" ? "check" : "text", required: !!f.isRequired, price, options: [] });
    }
    return { ...base, unit: "cm", fields };
  }
  const cfg = r.config as unknown as Partial<DConfig>;
  const priceSet = new Set(cfg.priceSelects ?? []);
  const fields: UiField[] = (cfg.selects ?? []).map((s) => {
    const fabric = s.name === cfg.fabricSelect;
    const sel = s.options.find((o) => o.selected) ?? s.options[0];
    return {
      id: s.name, label: s.label, kind: fabric ? "colour" as const : "select" as const, required: true, price: fabric || priceSet.has(s.name),
      options: s.options.map((o) => opt(o.id, o.text, { ...(sel && o.id === sel.id ? { def: true } : {}), ...(fabric ? { group: fabricGroup(o.text) } : {}) })),
    };
  });
  const L = cfg.limits ?? {};
  return { ...base, unit: "m", fields, limits: { wMin: L.gam_plotis?.minimum_value, wMax: L.gam_plotis?.maximum_value, hMin: L.gam_aukstis?.minimum_value, hMax: L.gam_aukstis?.maximum_value } };
}
