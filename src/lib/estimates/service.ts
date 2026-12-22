/**
 * «Расчёт смет» (server): rights, catalog seed, rules, CRUD with an optimistic lock for autosave, duplicate, link to an order /
 * client, estimate → КП. The calculator itself is pure (calc.ts); this file only loads, saves and caches the total.
 */
import { and, desc, eq, ilike, inArray, ne, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { HttpError, requireSession, type Session } from "@/lib/auth";
import { can, seesMoney } from "../auth/can";
import { assertOrderId, assertContactBiz } from "../auth/biz-guard";
import { t } from "@/i18n";
import { ymd } from "../time";
import { currentFormulas, withFormulas } from "./formulas/store";
import { calcEstimate, findItem, livePrices, settleLive, snapValid, type EstimateResult } from "./calc";
import { DEFAULT_RULES, mergeRules } from "./rules";
import { cloneDoc, newDoc } from "./blank";
import { EstimateDoc, LINE_KEYS, type CatalogItem, type EstimateRules, type EstimateStatus } from "./types";
import seed from "./seed-catalog.json";
import { SMART_CATALOG_SEED } from "./smart/catalog";
import { ensureSupplierSeeds, SUPPLIER_SEED_VERSION } from "./supplier-price/service";
import type { Estimate } from "../db/schema";

/** The client's last paper estimate is «Tāme (424)» (07.12.2026): the panel continues the numbering. */
export const FIRST_NUMBER = 425;

// ------------------------------------------------------------------ rights

/** Purchase prices out of a document (for roles without the cost right): line / snapshot / extra costs, «Citi». */
export function stripCostDoc(doc: EstimateDoc): EstimateDoc {
  const d = structuredClone(doc);
  d.costOther = 0;
  for (const p of d.positions) {
    for (const b of p.blocks) for (const k of LINE_KEYS) { const l = b.lines[k]; l.cost = null; if (l.snap) l.snap.cost = null; }
    for (const e of p.extras) { e.cost = null; if (e.supplier) { e.supplier.purchase = null; e.supplier.list = null; e.supplier.fx = null; } }
  }
  return d;
}
/** Purchase rates out of rules (work / tape / hook purchase). Works on a full rules object or a stored snapshot. */
export function stripCostRules<T extends Record<string, unknown> | EstimateRules | null | undefined>(r: T): T {
  if (!r) return r;
  const o = structuredClone(r) as Record<string, unknown> & { kinds?: Record<string, Record<string, unknown>> };
  if ("tapeCost" in o) o.tapeCost = null;
  if ("hookCost" in o) o.hookCost = 0;
  if (o.kinds) for (const v of Object.values(o.kinds)) if (v && typeof v === "object" && "workCost" in v) v.workCost = null;
  return o as T;
}
/** An estimate as a person may see it. */
export function estimateFor<E extends Pick<Estimate, "doc" | "rulesSnap">>(s: Session, e: E): E {
  if (canSeeCost(s)) return e;
  return { ...e, doc: stripCostDoc(e.doc), rulesSnap: stripCostRules(e.rulesSnap) };
}
/** Put the stored purchase prices back into a document saved by a role that never saw them. */
export function restoreCost(doc: EstimateDoc, stored: EstimateDoc): void {
  doc.costOther = stored.costOther;
  const blocks = new Map<string, EstimateDoc["positions"][number]["blocks"][number]>();
  const extras = new Map<string, EstimateDoc["positions"][number]["extras"][number]>();
  for (const p of stored.positions) { for (const b of p.blocks) blocks.set(b.id, b); for (const e of p.extras) extras.set(e.id, e); }
  for (const p of doc.positions) {
    for (const b of p.blocks) {
      const sb = blocks.get(b.id);
      for (const k of LINE_KEYS) {
        b.lines[k].cost = sb?.lines[k].cost ?? null;
        b.lines[k].snap = null; // retaken from the stored line (same name) or from the live catalog by snapshotDoc
      }
    }
    for (const e of p.extras) {
      const se = extras.get(e.id);
      e.cost = se?.cost ?? null;
      // the supplier's purchase price comes back only for the same link (same product, choices, size and time)
      if (e.supplier) {
        const ss = se?.supplier;
        const same = ss && ss.supplier === e.supplier.supplier && ss.product === e.supplier.product && ss.at === e.supplier.at && ss.w === e.supplier.w && ss.h === e.supplier.h;
        if (same) { e.supplier.purchase = ss.purchase; e.supplier.list = ss.list ?? null; e.supplier.fx = ss.fx; } else { e.supplier.purchase = null; e.supplier.fx = null; }
      }
    }
  }
}

/** Estimates are HomeStory prices: whoever sees orders and money (owner, manager, viewer); staff never (D-42). */
export function canReadEstimates(s: Session | null | undefined): boolean {
  return !!s && can(s, "nav.orders") && seesMoney(s) && (s.role === "owner" || s.businesses.includes("homestory"));
}
export function canWriteEstimates(s: Session | null | undefined): boolean {
  return canReadEstimates(s) && (s!.role === "owner" || s!.role === "manager");
}
/**
 * «Pašizmaksas aprēķins» (purchase prices, margin): the owner, people with the finance right, and the estimators — whoever may write
 * estimates (review 16.12: «Маржа» for the owner AND the estimators). Never in the client's PDF.
 */
/**
 * Who may change a rule for new estimates from a formula card («Правило для новых смет…»): the owner AND the estimators — whoever
 * writes estimates (owner 15.12). A reader, staff and a manager of another business may not.
 */
export function canEditRules(s: Session | null | undefined): boolean {
  return !!s && (s.role === "owner" || canWriteEstimates(s));
}
export function canSeeCost(s: Session | null | undefined): boolean {
  return !!s && (s.role === "owner" || can(s, "finance.read", { business: "homestory" }) || canWriteEstimates(s));
}

export async function estimatesSession(write: boolean): Promise<Session> {
  const s = await requireSession(write ? "editor" : "viewer");
  if (!(write ? canWriteEstimates(s) : canReadEstimates(s))) throw new HttpError(403, t("estimates.api.deny"));
  return s;
}

// ------------------------------------------------------------------ catalog and rules

type SeedItem = { kind: string; code: string; name: string; unit: string; price: number | null; cost: number | null; data: Record<string, unknown>; sort: number };
let seededVersion: string | null = null;

/** Insert the bundled catalog (sheets + Tkalns) once per version; rows a person edited (`origin=manual`) are never touched. */
export async function ensureCatalogSeeded(force = false): Promise<number> {
  const s = seed as { version: string; items: SeedItem[] };
  const version = `${s.version}+smart-${SMART_CATALOG_SEED.length}+sup-${SUPPLIER_SEED_VERSION}`;
  if (!force && seededVersion === version) return 0;
  // The smart fill's price codes (work:*, hook, tape:default, lining:default, montage:*, delivery:*, rail:*, bracket:*, runners:m,
  // bend, connector) and the 2024 Draper tape: every price the model writes is a catalog row the owner can edit.
  const smartItems: SeedItem[] = [
    ...SMART_CATALOG_SEED.map((x, i) => ({ kind: x.kind, code: x.code, name: x.name, unit: x.unit, price: x.price, cost: x.cost, data: x.data, sort: -500 + i })),
    { kind: "tape", code: "tape:1:2 draper", name: "1:2 Draper", unit: "m", price: 180, cost: null, data: { src: "Draper 2024: lente 1.8 (T(220)!I30)" }, sort: 50 },
  ];
  const rows = [...smartItems, ...s.items.filter((i) => i.code !== "tape:1:2")].map((i) => ({ kind: i.kind, code: i.code, name: i.name, unit: i.unit, priceCents: i.price, costCents: i.cost, data: { ...i.data, seed: version }, sort: i.sort, origin: "seed" }));
  let n = 0;
  for (let k = 0; k < rows.length; k += 200) {
    const r = await db().insert(schema.estimateCatalog).values(rows.slice(k, k + 200)).onConflictDoNothing({ target: schema.estimateCatalog.code }).returning({ id: schema.estimateCatalog.id });
    n += r.length;
  }
  n += await ensureSupplierSeeds();
  seededVersion = version;
  return n;
}

export async function loadCatalog(): Promise<CatalogItem[]> {
  await ensureCatalogSeeded();
  const rows = await db().select().from(schema.estimateCatalog).where(eq(schema.estimateCatalog.active, true));
  return rows
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.sort - b.sort || a.name.localeCompare(b.name))
    .map((r) => ({ id: r.id, kind: r.kind as CatalogItem["kind"], code: r.code, name: r.name, unit: r.unit, price: r.priceCents, cost: r.costCents, data: r.data }));
}

export const RULES_KEY = "active";
/** Rate codes of the catalog that ARE the rules' prices (the price screen edits them as catalog rows; the smart fill reads them). */
export const RATE_CODES = {
  "work:tulle": "kinds.tulle.workPrice", "work:dense": "kinds.curtain+blackout.workPrice", "work:roman": "kinds.roman.workPrice",
  hook: "hookPrice/hookCost", "tape:default": "tapePrice", "montage:rail_m": "montage.perMeter", "montage:blind": "montage.blinds",
  "montage:blind_min": "montage.blindsMin", "delivery:riga": "delivery.riga", "delivery:near": "delivery.near",
} as const;

/** Catalog rate rows over the stored rules: one source of truth for new estimates (old ones keep `rules_snap`). */
export function withCatalogRates(r: EstimateRules, catalog: readonly CatalogItem[]): EstimateRules {
  const by = new Map(catalog.filter((c) => c.code in RATE_CODES).map((c) => [c.code, c]));
  const p = (code: string) => by.get(code)?.price ?? null;
  const out = structuredClone(r);
  const set = (code: string, fn: (v: number) => void) => { const v = p(code); if (v !== null) fn(v); };
  set("work:tulle", (v) => { out.kinds.tulle.workPrice = v; });
  set("work:dense", (v) => { out.kinds.curtain.workPrice = v; out.kinds.blackout.workPrice = v; });
  set("work:roman", (v) => { out.kinds.roman.workPrice = v; });
  set("hook", (v) => { out.hookPrice = v; });
  const hc = by.get("hook")?.cost; if (hc != null) out.hookCost = hc;
  set("tape:default", (v) => { out.tapePrice = v; });
  set("montage:rail_m", (v) => { out.montage.perMeter = v; });
  set("montage:blind", (v) => { out.montage.blinds = v; });
  set("montage:blind_min", (v) => { out.montage.blindsMin = v; });
  for (const z of out.delivery) set(`delivery:${z.key}`, (v) => { z.price = v; });
  return out;
}

export async function loadRules(): Promise<EstimateRules> {
  const [[r], catalog, formulas] = await Promise.all([db().select().from(schema.estimateRules).where(eq(schema.estimateRules.key, RULES_KEY)), loadCatalog(), currentFormulas()]);
  // «Правила расчёта» (16.12): the calculation formulas in force ride along, a new estimate freezes them in `rules_snap`
  return withFormulas(withCatalogRates(mergeRules(r?.rules as Parameters<typeof mergeRules>[0], DEFAULT_RULES), catalog), formulas);
}
/** The math agent's final rules (B-rules.json / D-rules.json merged): stored over the defaults. */
export async function saveRules(rules: Record<string, unknown>, note = ""): Promise<EstimateRules> {
  if (rules.smart !== undefined) {
    const { SmartRules } = await import("./smart/rules");
    const ok = SmartRules.safeParse(rules.smart);
    if (!ok.success) throw new HttpError(422, t("estimates.prices.badSmart", { issue: ok.error.issues[0]?.path.join(".") ?? "" }));
    rules = { ...rules, smart: ok.data };
  }
  await db().insert(schema.estimateRules).values({ key: RULES_KEY, rules, note }).onConflictDoUpdate({ target: schema.estimateRules.key, set: { rules, note, updatedAt: new Date() } });
  return loadRules();
}

/** Fields of a fabric family a formula may name (`smart:families.<key>.<field>`). */
const FAMILY_FIELDS = new Set(["ratio", "passes", "allowance", "dropAllowance", "dropWidth", "maxH"]);
/** Rules values kept in cents (the formula shows euros). */
const RULES_CENTS = /^(montage\.|suppliers\.transport$|zaluzi\.transport$|dextera\.transport$|anwis\.transport$)/;

function setNumber(root: Record<string, unknown>, path: string[], value: number): boolean {
  let o: unknown = root;
  for (const seg of path.slice(0, -1)) {
    if (!o || typeof o !== "object" || Array.isArray(o) || !Object.hasOwn(o, seg)) return false;
    o = (o as Record<string, unknown>)[seg];
  }
  const last = path[path.length - 1];
  if (!o || typeof o !== "object" || Array.isArray(o) || typeof (o as Record<string, unknown>)[last] !== "number") return false;
  (o as Record<string, unknown>)[last] = value;
  return true;
}

/**
 * «Использовать по умолчанию для новых смет»: a coefficient of a formula (its key, see Fx.k) becomes the default.
 * `smart:<path>` → rules.smart, `rules:<path>` → the stored rules, `price:<code>` → the catalog row (value in euros).
 * Saved estimates keep their frozen rules (`rules_snap`) and price snapshots: only new estimates change.
 */
export async function saveDefault(key: string, value: number, who: string): Promise<{ key: string; value: number }> {
  const bad = () => new HttpError(422, t("estimates.fx.badDefault"));
  if (!Number.isFinite(value) || value < 0 || value > 100_000) throw bad();
  const m = /^(smart|rules|price):([\w.:-]{1,80})$/.exec(key);
  if (!m) throw bad();
  const [, kind, path] = m;
  if (kind === "price") {
    await ensureCatalogSeeded();
    const [row] = await db().select().from(schema.estimateCatalog).where(eq(schema.estimateCatalog.code, path));
    if (!row) throw bad();
    await db().update(schema.estimateCatalog).set({ priceCents: Math.round(value * 100), origin: "manual", updatedAt: new Date() }).where(eq(schema.estimateCatalog.id, row.id));
    return { key, value };
  }
  const [r] = await db().select().from(schema.estimateRules).where(eq(schema.estimateRules.key, RULES_KEY));
  const stored = { ...((r?.rules ?? {}) as Record<string, unknown>) };
  const segs = path.split(".");
  if (kind === "smart") {
    const { smartRulesOf } = await import("./smart/rules");
    const cur = structuredClone(smartRulesOf(stored.smart)) as unknown as Record<string, unknown> & { families: Record<string, unknown>[] };
    if (segs[0] === "families") {
      const fam = cur.families.find((f) => f.key === segs[1]);
      if (!fam || segs.length !== 3 || !FAMILY_FIELDS.has(segs[2])) throw bad();
      fam[segs[2]] = value;
    } else if (!setNumber(cur, segs, value)) throw bad();
    await saveRules({ ...stored, smart: cur }, `default ${key}: ${who}`);
    return { key, value };
  }
  const full = structuredClone(mergeRules(stored as Parameters<typeof mergeRules>[0], DEFAULT_RULES)) as unknown as Record<string, unknown>;
  if (!setNumber(full, segs, RULES_CENTS.test(path) ? Math.round(value * 100) : value)) throw bad();
  const { RulesInput } = await import("./types");
  const ok = RulesInput.safeParse(full);
  if (!ok.success) throw bad();
  await saveRules(full, `default ${key}: ${who}`);
  return { key, value };
}

/**
 * «Правила» → «Кронштейны отдельной строкой: да / нет» (owner 16.12; default no): stored as `rules.smart.bracketsLine`, read by the fill of
 * NEW estimates (saved estimates keep their frozen rules).
 */
export async function saveBracketsLine(on: boolean, who: string): Promise<{ bracketsLine: boolean }> {
  const [r] = await db().select().from(schema.estimateRules).where(eq(schema.estimateRules.key, RULES_KEY));
  const stored = { ...((r?.rules ?? {}) as Record<string, unknown>) };
  const { smartRulesOf } = await import("./smart/rules");
  await saveRules({ ...stored, smart: { ...smartRulesOf(stored.smart), bracketsLine: on } }, `brackets line ${on ? "on" : "off"}: ${who}`);
  return { bracketsLine: on };
}

export async function calcContext(): Promise<{ rules: EstimateRules; catalog: CatalogItem[] }> {
  const [catalog, formulas] = await Promise.all([loadCatalog(), currentFormulas()]);
  const [r] = await db().select().from(schema.estimateRules).where(eq(schema.estimateRules.key, RULES_KEY));
  return { rules: withFormulas(withCatalogRates(mergeRules(r?.rules as Parameters<typeof mergeRules>[0], DEFAULT_RULES), catalog), formulas), catalog };
}

/** Rules an estimate is calculated with: its frozen snapshot, or the current rules for rows made before 0044. */
export async function rulesFor(e: Pick<Estimate, "rulesSnap">): Promise<EstimateRules> {
  // a row made before 0044 has no frozen rules: today's prices, but never today's changed methods (existing estimates keep version 1)
  return e.rulesSnap ? mergeRules(e.rulesSnap as Parameters<typeof mergeRules>[0], DEFAULT_RULES) : withFormulas(await loadRules(), {});
}
export async function contextFor(e: Pick<Estimate, "rulesSnap">): Promise<{ rules: EstimateRules; catalog: CatalogItem[] }> {
  const [rules, catalog] = await Promise.all([rulesFor(e), loadCatalog()]);
  return { rules, catalog };
}

/**
 * Freeze automatic prices into `line.snap` (history safety). Lines that already carry a valid snapshot keep it; a snapshot the
 * editor dropped is carried over from the stored document (same block id and line, same «Veids»). A fabric missing from the
 * catalog is not frozen (it would freeze 0 €).
 */
export function snapshotDoc(doc: EstimateDoc, rules: EstimateRules, catalog: readonly CatalogItem[], stored?: EstimateDoc | null): EstimateDoc {
  const prev = new Map<string, EstimateDoc["positions"][number]["blocks"][number]>();
  for (const p of stored?.positions ?? []) for (const b of p.blocks) prev.set(b.id, b);
  for (const p of doc.positions) for (const b of p.blocks) {
    const live = livePrices(b, rules, catalog);
    for (const k of LINE_KEYS) {
      const l = b.lines[k];
      if (l.snap && snapValid(l)) continue;
      const old = prev.get(b.id)?.lines[k]?.snap;
      if (old && snapValid({ name: l.name, snap: old })) { l.snap = old; continue; }
      l.snap = k === "fabric" && !live.fabric.found ? null : { name: l.name, price: live[k].price, cost: live[k].cost, discount: live[k].discount };
    }
  }
  return doc;
}

// ------------------------------------------------------------------ CRUD

export type EstimateListItem = Pick<Estimate, "id" | "number" | "status" | "title" | "clientName" | "totalCents" | "orderId" | "contactId" | "quoteId" | "source"> & { updatedAt: string; createdAt: string };

export async function listEstimates(o: { q?: string; status?: EstimateStatus | "all" | "active"; limit?: number } = {}): Promise<EstimateListItem[]> {
  const e = schema.estimates;
  const conds = [];
  const q = (o.q ?? "").trim();
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    conds.push(or(ilike(e.title, like), ilike(e.clientName, like), sql`${e.number}::text like ${like}`, sql`${e.doc}->'client'->>'phone' ilike ${like}`, sql`${e.doc}->'client'->>'address' ilike ${like}`));
  }
  if (!o.status || o.status === "active") conds.push(ne(e.status, "archived"));
  else if (o.status !== "all") conds.push(eq(e.status, o.status));
  const rows = await db().select({
    id: e.id, number: e.number, status: e.status, title: e.title, clientName: e.clientName, totalCents: e.totalCents, orderId: e.orderId,
    contactId: e.contactId, quoteId: e.quoteId, source: e.source, updatedAt: e.updatedAt, createdAt: e.createdAt,
  }).from(e).where(conds.length ? and(...conds) : undefined).orderBy(desc(e.updatedAt)).limit(Math.min(o.limit ?? 200, 500));
  return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString(), createdAt: r.createdAt.toISOString() }));
}

export async function getEstimate(id: string): Promise<Estimate> {
  const [r] = await db().select().from(schema.estimates).where(eq(schema.estimates.id, id));
  if (!r) throw new HttpError(404, t("estimates.api.notFound"));
  return r;
}

function titleOf(doc: EstimateDoc): string {
  const rooms = doc.positions.map((p) => p.room.trim()).filter(Boolean);
  const kinds = [...new Set(doc.positions.map((p) => p.productType.trim()).filter(Boolean))];
  return [rooms.slice(0, 4).join(", "), kinds.join(", ")].filter(Boolean).join(" · ").slice(0, 200);
}

/** Totals for the list cache (and for callers that need the numbers once). */
export async function computeEstimate(doc: EstimateDoc, e?: Pick<Estimate, "rulesSnap"> | null): Promise<EstimateResult> {
  const { rules, catalog } = e ? await contextFor(e) : await calcContext();
  return calcEstimate(doc, rules, catalog);
}

async function nextNumber(): Promise<number> {
  const [r] = await db().select({ n: sql<number | null>`max(${schema.estimates.number})` }).from(schema.estimates);
  return Math.max(FIRST_NUMBER, (r?.n ?? 0) + 1);
}

export type CreateInput = {
  doc?: EstimateDoc; source?: "manual" | "text" | "voice" | "telegram" | "duplicate"; sourceText?: string;
  contactId?: string | null; orderId?: string | null; dealId?: string | null; status?: EstimateStatus;
  /** Duplicate keeps the source's frozen rules. */
  rulesSnap?: Record<string, unknown> | null;
};

/** Prefill the client block from the order / contact (the sheet's Pasūtītājs / Adrese / Telefona numurs). */
async function prefillClient(doc: EstimateDoc, contactId: string | null, orderId: string | null): Promise<{ contactId: string | null; dealId: string | null }> {
  let dealId: string | null = null;
  if (orderId) {
    const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId));
    if (!o) throw new HttpError(404, t("estimates.api.orderNotFound"));
    contactId = contactId ?? o.contactId;
    dealId = o.dealId;
    if (!doc.client.address && o.address) doc.client.address = o.address;
    if (!doc.orderNo) doc.orderNo = String(o.number);
    if (!doc.orderDate) doc.orderDate = ymd(o.createdAt);
  }
  if (contactId) {
    const [c] = await db().select({ name: schema.contacts.name, phone: schema.contacts.phone, address: schema.contacts.address, language: schema.contacts.language })
      .from(schema.contacts).where(eq(schema.contacts.id, contactId));
    if (c) {
      if (!doc.client.name) doc.client.name = c.name;
      if (!doc.client.phone && c.phone) doc.client.phone = c.phone;
      if (!doc.client.address && c.address) doc.client.address = c.address;
    }
  }
  return { contactId, dealId };
}

export async function createEstimate(input: CreateInput, actor: { id?: string | null }): Promise<Estimate> {
  const { rules: current, catalog } = await calcContext();
  const rules = input.rulesSnap ? mergeRules(input.rulesSnap as Parameters<typeof mergeRules>[0], DEFAULT_RULES) : current;
  for (let attempt = 0; attempt < 4; attempt++) {
    const number = await nextNumber();
    const doc = EstimateDoc.parse(structuredClone(input.doc ?? newDoc({}, rules)));
    doc.number = String(number);
    if (!doc.date) doc.date = ymd(new Date());
    if (!doc.payments.length) doc.payments = rules.paymentLabels.map((label) => ({ label, date: "", amount: null }));
    const link = await prefillClient(doc, input.contactId ?? null, input.orderId ?? null);
    snapshotDoc(doc, rules, catalog);
    const total = calcEstimate(doc, rules, catalog).totalWithDiscount;
    try {
      const [r] = await db().insert(schema.estimates).values({
        number, status: input.status ?? "draft", title: titleOf(doc), clientName: doc.client.name.slice(0, 160), doc, totalCents: total,
        contactId: link.contactId, orderId: input.orderId ?? null, dealId: input.dealId ?? link.dealId, source: input.source ?? "manual",
        sourceText: (input.sourceText ?? "").slice(0, 30000), createdBy: actor.id ?? null, rulesSnap: (input.rulesSnap ?? rules) as unknown as Record<string, unknown>,
      }).returning();
      return r;
    } catch (e) {
      if (attempt === 3 || (e as { code?: string; cause?: { code?: string } }).code !== "23505" && (e as { cause?: { code?: string } }).cause?.code !== "23505") throw e;
    }
  }
  throw new Error("unreachable");
}

export class StaleEstimate extends HttpError {
  constructor(readonly current: Estimate) { super(409, t("estimates.api.stale")); }
}

/** Autosave: the whole document with the revision the editor started from. A stale revision → 409 with the current row. */
export async function saveEstimate(id: string, doc: EstimateDoc, rev: number, patch: { status?: EstimateStatus; rulesSnap?: EstimateRules; refresh?: boolean; keepCost?: boolean } = {}): Promise<Estimate> {
  const parsed = EstimateDoc.parse(doc);
  const cur = await getEstimate(id);
  // A person without the cost right got the document with purchase prices stripped: never let their save wipe them.
  if (patch.keepCost) restoreCost(parsed, cur.doc);
  const { rules, catalog } = patch.rulesSnap ? { rules: patch.rulesSnap, catalog: await loadCatalog() } : await contextFor(cur);
  // hand formulas with words follow the sizes in the stored numbers too (the list, the bot, the learning read them)
  for (const p of parsed.positions) settleLive(p, parsed, rules, catalog);
  snapshotDoc(parsed, rules, catalog, patch.refresh ? null : cur.doc);
  const total = calcEstimate(parsed, rules, catalog).totalWithDiscount;
  const [r] = await db().update(schema.estimates).set({
    ...(patch.rulesSnap ? { rulesSnap: patch.rulesSnap as unknown as Record<string, unknown> } : {}),
    doc: parsed, title: titleOf(parsed), clientName: parsed.client.name.slice(0, 160), totalCents: total, rev: sql`${schema.estimates.rev} + 1`,
    updatedAt: new Date(), ...(patch.status ? { status: patch.status } : {}),
  }).where(and(eq(schema.estimates.id, id), eq(schema.estimates.rev, rev))).returning();
  if (r) return r;
  throw new StaleEstimate(await getEstimate(id));
}

/**
 * «Обновить цены из прайса»: the current rules become the estimate's snapshot, every line snapshot is retaken from the current
 * catalog, extra lines named exactly like a catalog item take its current price. Typed prices (overrides) stay.
 */
/** The refreshed document and rules (nothing saved): the shared part of «Обновить цены из прайса» and its «прайс изменился» check. */
async function refreshed(e: Estimate): Promise<{ doc: EstimateDoc; rules: EstimateRules; changed: number; before: number; catalog: CatalogItem[] }> {
  const { rules: current, catalog } = await calcContext();
  const old = await rulesFor(e);
  // prices are refreshed, the calculation methods stay the estimate's own («Правила расчёта» change NEW estimates only)
  const rules = withFormulas(current, old.formulas ?? {});
  const before = calcEstimate(e.doc, old, catalog).totalWithDiscount;
  const doc = structuredClone(e.doc);
  let changed = 0;
  const { refillPosition, smartPositionOf } = await import("./fill");
  for (let i = 0; i < doc.positions.length; i++) {
    // A position from the smart fill is recalculated with its stored input (the person's chip choices stay).
    const sp = doc.positions[i];
    if (sp.smart?.input) doc.positions[i] = refillPosition(sp, smartPositionOf(sp), rules, catalog, doc.montageMode === "with").position;
  }
  for (const p of doc.positions) {
    if (p.smart?.input) continue;
    for (const b of p.blocks) for (const k of LINE_KEYS) b.lines[k].snap = null;
    for (const x of p.extras) {
      const it = findItem(catalog, ["service", "rail", "blind", "hardware", "tkalns"], x.name);
      if (it && it.price !== null && it.name.toLowerCase() === x.name.trim().toLowerCase() && it.price !== x.price) { x.price = it.price; changed++; }
    }
  }
  return { doc, rules, changed, before, catalog };
}

/**
 * «Обновить цены из прайса»: the current rules become the estimate's snapshot, every line snapshot is retaken from the current
 * catalog, extra lines named exactly like a catalog item take its current price. Typed prices (overrides) stay.
 */
export async function refreshPrices(id: string, rev: number): Promise<{ estimate: Estimate; changed: number }> {
  const e = await getEstimate(id);
  if (e.rev !== rev) throw new StaleEstimate(e);
  const { doc, rules, changed: n, before, catalog } = await refreshed(e);
  let changed = n;
  const estimate = await saveEstimate(id, doc, rev, { rulesSnap: rules, refresh: true });
  if (calcEstimate(estimate.doc, rules, catalog).totalWithDiscount !== before) changed++;
  return { estimate, changed };
}

/** «Прайс изменился»: would «Обновить цены из прайса» change a price or the total of this estimate? (nothing is saved) */
export async function pricesChanged(e: Estimate): Promise<boolean> {
  if (!e.doc.positions.length) return false;
  const { doc, rules, changed, before, catalog } = await refreshed(e);
  return changed > 0 || calcEstimate(doc, rules, catalog).totalWithDiscount !== before;
}

export async function setStatus(id: string, status: EstimateStatus): Promise<Estimate> {
  const [r] = await db().update(schema.estimates).set({ status, updatedAt: new Date(), rev: sql`${schema.estimates.rev} + 1` }).where(eq(schema.estimates.id, id)).returning();
  if (!r) throw new HttpError(404, t("estimates.api.notFound"));
  return r;
}

export async function duplicateEstimate(id: string, actor: { id?: string | null }): Promise<Estimate> {
  const src = await getEstimate(id);
  const doc = cloneDoc(src.doc);
  doc.date = "";
  doc.payments = doc.payments.map((p) => ({ ...p, date: "", amount: null }));
  return createEstimate({ doc, source: "duplicate", contactId: src.contactId, orderId: src.orderId, dealId: src.dealId, rulesSnap: src.rulesSnap }, actor);
}

/** Link to an order (and its client) — or unlink with null. Rights on the order are checked by the caller. */
/** «Привязать клиента»: the estimate goes to the client card (its name / phone / address fill the empty fields). null unlinks. */
export async function linkContact(id: string, contactId: string | null): Promise<Estimate> {
  const e = await getEstimate(id);
  const doc = structuredClone(e.doc);
  if (contactId) await prefillClient(doc, contactId, null);
  const [r] = await db().update(schema.estimates).set({
    contactId, doc, clientName: doc.client.name.slice(0, 160), updatedAt: new Date(), rev: sql`${schema.estimates.rev} + 1`,
  }).where(eq(schema.estimates.id, id)).returning();
  return r;
}

export async function linkOrder(id: string, orderId: string | null): Promise<Estimate> {
  const e = await getEstimate(id);
  if (!orderId) {
    const [r] = await db().update(schema.estimates).set({ orderId: null, updatedAt: new Date(), rev: sql`${schema.estimates.rev} + 1` }).where(eq(schema.estimates.id, id)).returning();
    return r;
  }
  const doc = structuredClone(e.doc);
  const link = await prefillClient(doc, e.contactId, orderId);
  const total = (await computeEstimate(doc, e)).totalWithDiscount;
  const [r] = await db().update(schema.estimates).set({
    orderId, contactId: link.contactId, dealId: link.dealId, doc, clientName: doc.client.name.slice(0, 160), totalCents: total, updatedAt: new Date(), rev: sql`${schema.estimates.rev} + 1`,
  }).where(eq(schema.estimates.id, id)).returning();
  return r;
}

/**
 * Estimate → КП of its order: one КП line per position (room · product, qty = windows, price = per window with blocks, extras and
 * montage), delivery as its own line, the estimate's discount as the КП discount. The КП stays a draft for the person to send.
 */
export async function toQuote(id: string, actor: { id?: string | null; name?: string }): Promise<{ quoteId: string; orderId: string }> {
  const e = await getEstimate(id);
  if (!e.orderId) throw new HttpError(422, t("estimates.api.needOrder"));
  const r = await computeEstimate(e.doc, e);
  const { createQuote, updateDraft } = await import("../quote");
  const q = await createQuote(e.orderId, actor);
  if (q.status !== "draft") throw new HttpError(409, t("estimates.api.quoteFrozen", { number: q.number }));
  const lines = e.doc.positions.map((p, i) => {
    const pr = r.positions[i];
    const size = p.width && p.height ? ` ${String(p.width).replace(".", ",")}×${String(p.height).replace(".", ",")} m` : "";
    const title = [p.room.trim(), p.productType.trim()].filter(Boolean).join(" · ") + size;
    return { title: (title || `#${i + 1}`).slice(0, 200), qty: pr.windows, unit: "шт", price: pr.perWindow / 100 };
  }).filter((l) => l.price > 0);
  if (r.delivery > 0) lines.push({ title: "Transporta pakalpojumi", qty: 1, unit: "услуга", price: r.delivery / 100 });
  const lang = e.doc.language;
  await updateDraft(q.id, {
    lines, discountPercent: e.doc.discount, discountLabel: q.discountLabel, prepayPercent: Number(q.prepayPercent), terms: q.terms,
    language: lang, validUntil: q.validUntil,
  });
  await db().update(schema.estimates).set({ quoteId: q.id, updatedAt: new Date(), rev: sql`${schema.estimates.rev} + 1` }).where(eq(schema.estimates.id, id));
  return { quoteId: q.id, orderId: e.orderId };
}

/** Rights of a write that touches links: the order (staff: only own; another business: 403) and the contact. */
export async function assertEstimateLinks(s: Session, l: { orderId?: string | null; contactId?: string | null }): Promise<void> {
  await assertOrderId(s, l.orderId);
  await assertContactBiz(s, l.contactId, "homestory");
}

/** Orders to link in the editor (last 50, by number or client). */
export async function orderChoices(q: string): Promise<{ id: string; number: number; client: string; address: string }[]> {
  const o = schema.orders, c = schema.contacts;
  const like = `%${q.trim()}%`;
  const rows = await db().select({ id: o.id, number: o.number, client: c.name, address: o.address }).from(o).leftJoin(c, eq(c.id, o.contactId))
    .where(q.trim() ? or(ilike(c.name, like), sql`${o.number}::text like ${like}`, ilike(o.address, like)) : undefined).orderBy(desc(o.createdAt)).limit(30);
  return rows.map((r) => ({ ...r, client: r.client ?? "" }));
}

export async function estimatesOfOrder(orderId: string) {
  return db().select({ id: schema.estimates.id, number: schema.estimates.number, status: schema.estimates.status, totalCents: schema.estimates.totalCents })
    .from(schema.estimates).where(and(eq(schema.estimates.orderId, orderId), inArray(schema.estimates.status, ["draft", "ready", "sent", "accepted"]))).orderBy(desc(schema.estimates.number));
}

// ------------------------------------------------------------------ «Прайс для смет»: catalog and rules editing

export type CatalogRow = CatalogItem & { active: boolean; origin: string; updatedAt: string };

/** Everything, removed rows too (they can be restored). Purchase prices only for those who see the cost section. */
export async function listCatalogAll(withCost: boolean): Promise<CatalogRow[]> {
  await ensureCatalogSeeded();
  const [rows, rules] = await Promise.all([db().select().from(schema.estimateCatalog), loadRules()]);
  // Roman matrices: the sell price of each cell (D-rules: ceil to a whole euro of purchase × markup); purchase only with the cost right.
  const dataOf = (r: (typeof rows)[number]): Record<string, unknown> => {
    if (r.kind === "roman_mech" && Array.isArray(r.data.cells)) {
      const cells = (r.data.cells as { cost?: number | null }[]).map((c) => ({ ...c, sell: c.cost != null ? Math.ceil((c.cost * rules.tkalnsMarkup) / 100) * 100 : null, cost: withCost ? c.cost ?? null : null }));
      return { ...r.data, cells };
    }
    if (!withCost && ("costColoured" in r.data || "rollBuyCents" in r.data)) { const { costColoured: _c, rollBuyCents: _r, cutBuyCents: _u, ...rest } = r.data; void _c; void _r; void _u; return rest; }
    return r.data;
  };
  return rows
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.sort - b.sort || a.name.localeCompare(b.name))
    .map((r) => ({ id: r.id, kind: r.kind as CatalogItem["kind"], code: r.code, name: r.name, unit: r.unit, price: r.priceCents, cost: withCost ? r.costCents : null, data: dataOf(r), active: r.active, origin: r.origin, updatedAt: r.updatedAt.toISOString() }));
}

export type CatalogPatch = { name?: string; unit?: string; price?: number | null; cost?: number | null; active?: boolean; data?: Record<string, unknown> };

/** A person's edit: the row becomes `origin=manual`, so a new seed never overwrites it. Saved estimates keep their snapshots. */
export async function updateCatalogItem(id: string, patch: CatalogPatch, withCost: boolean): Promise<CatalogRow> {
  const [cur] = await db().select().from(schema.estimateCatalog).where(eq(schema.estimateCatalog.id, id));
  if (!cur) throw new HttpError(404, t("estimates.api.notFound"));
  const set: Partial<typeof schema.estimateCatalog.$inferInsert> = { origin: "manual", updatedAt: new Date() };
  if (patch.name !== undefined) { const n = patch.name.trim(); if (!n) throw new HttpError(422, t("estimates.prices.needName")); set.name = n.slice(0, 200); }
  if (patch.unit !== undefined) set.unit = patch.unit.trim().slice(0, 16) || cur.unit;
  if (patch.price !== undefined) set.priceCents = patch.price;
  if (patch.cost !== undefined && withCost) set.costCents = patch.cost;
  if (patch.active !== undefined) set.active = patch.active;
  if (patch.data) set.data = { ...cur.data, ...patch.data };
  // a typed sell price of a row with a price formula (its own or its supplier's) is kept when the supplier rule is applied («изменено · вернуть расчёт»)
  if (patch.price !== undefined && (typeof cur.data.supplier === "string" || typeof cur.data.priceFormula === "string")) set.data = { ...(set.data ?? cur.data), priceManual: true };
  // Tkalns: a new purchase price moves the sell price by the markup (the person can still type the sell price).
  if (cur.kind === "tkalns" && patch.cost !== undefined && withCost && patch.price === undefined && patch.cost !== null) {
    set.priceCents = Math.round(patch.cost * (await loadRules()).tkalnsMarkup);
  }
  await db().update(schema.estimateCatalog).set(set).where(eq(schema.estimateCatalog.id, id));
  return (await listCatalogAll(withCost)).find((r) => r.id === id)!;
}

export async function createCatalogItem(i: { kind: CatalogItem["kind"]; name: string; unit?: string; price?: number | null; cost?: number | null; data?: Record<string, unknown> }, withCost: boolean): Promise<CatalogRow> {
  const name = i.name.trim();
  if (!name) throw new HttpError(422, t("estimates.prices.needName"));
  const code = `${i.kind}:manual:${name.toLowerCase().replace(/\s+/g, " ").slice(0, 80)}:${Date.now().toString(36)}`;
  const [r] = await db().insert(schema.estimateCatalog).values({
    kind: i.kind, code, name: name.slice(0, 200), unit: (i.unit ?? (i.kind === "fabric" || i.kind === "tape" || i.kind === "rail" ? "m" : "gab.")).slice(0, 16),
    priceCents: i.price ?? null, costCents: withCost ? i.cost ?? null : null, data: i.data ?? {}, origin: "manual", sort: -1000,
  }).returning();
  return (await listCatalogAll(withCost)).find((x) => x.id === r.id)!;
}

/**
 * «Подобрать строки» for one position, or a chip choice of its assumptions: the smart fill re-runs on the position (its stored
 * input, or what the editor rows say) with the estimate's frozen rules and the current catalog; the position is replaced.
 */
export async function suggestPosition(id: string, rev: number, positionId: string, choice?: { key: string; item?: number; value: string }): Promise<{ estimate: Estimate; assumptions: string[]; lost: number }> {
  const e = await getEstimate(id);
  if (e.rev !== rev) throw new StaleEstimate(e);
  const { smartPositionWithSize, applyChoice, refillPosition } = await import("./fill");
  const doc = structuredClone(e.doc);
  const i = doc.positions.findIndex((p) => p.id === positionId);
  if (i < 0) throw new HttpError(404, t("estimates.api.positionNotFound"));
  const p = doc.positions[i];
  // the window size typed in the editor is the truth (owner 15.12, №437): the stored openings follow it, a supplier blind is re-priced for it
  const sized = smartPositionWithSize(p);
  let input = sized.input;
  if (choice) input = applyChoice(input, choice, choice.value);
  const { rules, catalog } = await contextFor(e);
  if (p.smart?.input) { const { repriceBlinds } = await import("../suppliers/blinds"); await repriceBlinds(input, sized.before, { rules }).catch(() => undefined); }
  // a blind said in words without its supplier price (a colour / system chip, or never priced): looked up and priced again
  if (input.items.some((it) => it.type === "blind" && it.fabric !== undefined && !it.supplier)) {
    const { resolveBlinds } = await import("../suppliers/blinds");
    await resolveBlinds([input], { rules }).catch(() => undefined);
  }
  const r = refillPosition(p, input, rules, catalog, doc.montageMode === "with");
  doc.positions[i] = r.position;
  const estimate = await saveEstimate(id, doc, rev);
  // hand edits that found no line to go to (the row is gone or means something else now): the editor says so with «Вернуть»
  return { estimate, assumptions: r.result.assumptions.map((a) => a.text), lost: r.lost };
}
