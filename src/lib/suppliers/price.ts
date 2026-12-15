/**
 * Live supplier pricing for estimates: `price(supplier, productKey, choices, w, h)` (metres) → the net purchase price with its source.
 *  1. the same request priced in the last 12 h → that price (it is a live price, shown with its time);
 *  2. a live call to the supplier (timeout 8 s, 2 retries, polite limiter) → stored in the cache;
 *  3. the supplier does not answer / the login fails → the latest cached price («кеш от …»), else the snapshot («по снимку от …»).
 * A size the supplier refuses is `allowed: false` (dborders clientPrice ≤ 0, Dextera «Not manufacturable: gam_…»).
 */
import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { SupplierId, SupplierProduct } from "@/lib/db/schema/suppliers";
import { dextera, markResult, zaluzi } from "./accounts";
import { productRow, productView } from "./catalog";
import { fabricGroup, sizeRefused } from "./dextera";
import { missingRequired } from "./zaluzi";
import { SupplierError } from "./http";
import { snapshotPrice, type Snapshot } from "./snapshot";
import type { DConfig, PriceAnswer, ZConfig } from "./types";

const C = () => schema.supplierPriceCache;
export const FRESH_MS = 12 * 3600_000;

/** Every choice the product has, defaults filled in (so the same configuration always hashes the same). */
export function fullChoices(r: SupplierProduct, choices: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const v = productView(r);
  for (const f of v.fields) {
    const want = choices[f.id];
    if (want !== undefined) { out[f.id] = String(want); continue; }
    const d = f.options.find((o) => o.def);
    if (d) out[f.id] = d.id;
  }
  return out;
}

export const configHash = (choices: Record<string, string>) =>
  createHash("sha256").update(JSON.stringify(Object.keys(choices).sort().map((k) => [k, choices[k]]))).digest("hex").slice(0, 32);

const mmOf = (m: number) => Math.round(m * 1000);

async function cached(s: SupplierId, key: string, hash: string, wMm: number, hMm: number) {
  const [r] = await db().select().from(C()).where(and(eq(C().supplier, s), eq(C().productKey, key), eq(C().configHash, hash), eq(C().wMm, wMm), eq(C().hMm, hMm))).orderBy(desc(C().fetchedAt)).limit(1);
  return r ?? null;
}

export async function storeCache(s: SupplierId, key: string, hash: string, wMm: number, hMm: number, purchase: number | null, list: number | null, allowed: boolean, at = new Date()) {
  await db().insert(C()).values({ supplier: s, productKey: key, configHash: hash, wMm, hMm, purchaseCents: purchase, listCents: list, allowed, fetchedAt: at })
    .onConflictDoUpdate({ target: [C().supplier, C().productKey, C().configHash, C().wMm, C().hMm], set: { purchaseCents: purchase, listCents: list, allowed, fetchedAt: at } });
}

/** Required choices of a product that the set does not have (dborders colour / required selects, Dextera fabric); [] = complete. */
export function missingChoices(r: SupplierProduct, choices: Record<string, string>): string[] {
  if (r.supplier === "zaluzi") {
    const cfg = r.config as unknown as Partial<ZConfig>;
    return cfg.fields?.length ? missingRequired({ fields: cfg.fields, colors: cfg.colors }, choices) : [];
  }
  const cfg = r.config as unknown as Partial<DConfig>;
  const sel = cfg.fabricSelect ? cfg.selects?.find((s) => s.name === cfg.fabricSelect) : undefined;
  if (!sel) return [];
  const id = choices[sel.name];
  return id && (!sel.options.length || sel.options.some((o) => o.id === id)) ? [] : [sel.label || "ткань"];
}

/** One live price (no cache). Throws SupplierError when the supplier cannot be asked, SupplierError("choice") when a required choice is missing. */
export async function livePrice(r: SupplierProduct, choices: Record<string, string>, wM: number, hM: number): Promise<{ purchase: number | null; list: number | null; allowed: boolean; note?: string }> {
  const missing = missingChoices(r, choices);
  if (missing.length) throw new SupplierError("choice", `выберите: ${missing.join(", ")}`);
  if (r.supplier === "zaluzi") {
    const cfg = r.config as unknown as ZConfig;
    if (!cfg.configurationId || !cfg.fields?.length) throw new SupplierError("bad", "no configuration");
    const res = await zaluzi().calculate(cfg, choices, wM * 100, hM * 100);
    return { purchase: res.purchase, list: null, allowed: res.purchase !== null, ...(res.info ? { note: String(res.info).slice(0, 200) } : {}) };
  }
  const cfg = r.config as unknown as DConfig;
  if (!cfg.tmpl || !cfg.measures?.length) throw new SupplierError("bad", "no configuration");
  const info = await dextera().price(cfg, choices, wM, hM);
  if (sizeRefused(info)) return { purchase: null, list: null, allowed: false };
  const p = typeof info.price === "number" && info.price > 0 ? Math.round(info.price * 100) : null;
  return { purchase: p, list: typeof info.list_price === "number" ? Math.round(info.list_price * 100) : null, allowed: p !== null };
}

/** Text of a chosen Dextera fabric (for its price group). */
export function fabricTextOf(r: SupplierProduct) {
  const cfg = r.config as unknown as Partial<DConfig>;
  return (id: string) => cfg.selects?.find((s) => s.name === cfg.fabricSelect)?.options.find((o) => o.id === id)?.text;
}

/** Colour / fabric group of a choice set (for the price watch): dborders colour group, Dextera bracket code; "" = unknown. */
export function groupKeyOf(r: SupplierProduct, choices: Record<string, string>): string {
  if (r.supplier === "dextera") { const cfg = r.config as unknown as Partial<DConfig>; const id = cfg.fabricSelect ? choices[cfg.fabricSelect] : undefined; return id ? fabricGroup(fabricTextOf(r)(id) ?? "") : ""; }
  const cfg = r.config as unknown as Partial<ZConfig>;
  for (const list of Object.values(cfg.colors ?? {})) for (const c of list) if (Object.values(choices).includes(String(c.id))) return c.g ?? "";
  const snap = r.snapshot as Snapshot | null;
  for (const v of Object.values(choices)) { const g = snap?.colourGroup?.[v]; if (g) return g; }
  return "";
}

export async function price(s: SupplierId, productKey: string, choices: Record<string, string>, wM: number, hM: number, opts: { now?: Date; skipFresh?: boolean } = {}): Promise<PriceAnswer & { choices: Record<string, string> }> {
  const r = await productRow(s, productKey);
  if (!r) throw new SupplierError("bad", "unknown product");
  const all = fullChoices(r, choices);
  const hash = configHash(all);
  const wMm = mmOf(wM), hMm = mmOf(hM);
  const now = opts.now ?? new Date();
  // a required choice (colour, fabric) is missing: no price at all — the portal would answer a cheaper, wrong one, and a cache / snapshot hit would hide it
  const missing = missingChoices(r, all);
  if (missing.length) return { purchase: null, list: null, allowed: false, source: "live", at: now.toISOString(), missing, choices: all };
  const hit = await cached(s, productKey, hash, wMm, hMm);
  if (hit && !opts.skipFresh && now.getTime() - hit.fetchedAt.getTime() < FRESH_MS) {
    return { purchase: hit.purchaseCents, list: hit.listCents, allowed: hit.allowed, source: "live", at: hit.fetchedAt.toISOString(), choices: all };
  }
  let failure: unknown = null;
  try {
    const live = await livePrice(r, all, wM, hM);
    await storeCache(s, productKey, hash, wMm, hMm, live.purchase, live.list, live.allowed, now);
    await markResult(s, null).catch(() => undefined);
    await ensureWatch(r, all, wMm, hMm, live.purchase).catch(() => undefined);
    return { purchase: live.purchase, list: live.list, allowed: live.allowed, source: "live", at: now.toISOString(), ...(live.note ? { note: live.note } : {}), choices: all };
  } catch (e) {
    failure = e;
    await markResult(s, e).catch(() => undefined);
  }
  const why = failure instanceof SupplierError && (failure.code === "auth" || failure.code === "off") ? "login" : "noanswer";
  // 15.12: the reason stays visible (owner-only API; our own messages / HTTP status, never a secret) — «noanswer» alone hid a bug
  const reason = failure instanceof Error ? `${failure instanceof SupplierError ? failure.code : failure.name}: ${failure.message}`.slice(0, 240) : String(failure).slice(0, 240);
  if (hit) return { purchase: hit.purchaseCents, list: hit.listCents, allowed: hit.allowed, source: "cache", at: hit.fetchedAt.toISOString(), note: why, reason, choices: all };
  const snap = r.snapshot as Snapshot | null;
  if (snap && r.snapshotAt) {
    const sp = snapshotPrice(snap, all, wMm, hMm, fabricTextOf(r));
    return { purchase: sp.purchase, list: sp.list, allowed: sp.purchase !== null, source: "snapshot", at: r.snapshotAt.toISOString(), note: why, reason, choices: all };
  }
  throw failure instanceof SupplierError ? failure : new SupplierError("network", "no price");
}

/** Text of the chosen colour (dborders) / fabric (Dextera) of a choice set; "" = none. */
export function colourTextOf(r: SupplierProduct, choices: Record<string, string>): string {
  if (r.supplier === "dextera") {
    const cfg = r.config as unknown as Partial<DConfig>;
    const id = cfg.fabricSelect ? choices[cfg.fabricSelect] : undefined;
    return id ? fabricTextOf(r)(id) ?? "" : "";
  }
  const cfg = r.config as unknown as Partial<ZConfig>;
  const colour = cfg.fields?.find((f) => f.type === "Color");
  const want = colour ? choices[String(colour.fieldId)] : undefined;
  if (!want) return "";
  for (const list of Object.values(cfg.colors ?? {})) { const c = list.find((x) => String(x.id) === want); if (c) return c.text; }
  return "";
}

const cmText = (mm: number) => String(Math.round(mm) / 10).replace(".", ",");
/** «Alu 50 мм, лесенка · 100×150 · 50-0001»: the product's title, the size in cm and the colour / fabric text. */
export function watchLabel(r: Pick<SupplierProduct, "title" | "key" | "supplier" | "config">, choices: Record<string, string>, wMm: number, hMm: number): string {
  return [r.title || r.key, `${cmText(wMm)}×${cmText(hMm)}`, colourTextOf(r as SupplierProduct, choices)].filter(Boolean).join(" · ");
}

/** A product priced from an estimate becomes a reference point of the nightly price watch (one per product × colour / fabric group). */
export async function ensureWatch(r: SupplierProduct, choices: Record<string, string>, wMm: number, hMm: number, cents: number | null): Promise<void> {
  if (cents === null) return;
  const group = groupKeyOf(r, choices);
  const label = watchLabel(r, choices, wMm, hMm);
  await db().insert(schema.supplierPriceWatch).values({ supplier: r.supplier, productKey: r.key, groupKey: group, label, choices, wMm, hMm, lastCents: cents, lastAt: new Date() }).onConflictDoNothing();
}
