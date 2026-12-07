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
import { calcEstimate, type EstimateResult } from "./calc";
import { DEFAULT_RULES, mergeRules } from "./rules";
import { cloneDoc, newDoc } from "./blank";
import { EstimateDoc, type CatalogItem, type EstimateRules, type EstimateStatus } from "./types";
import seed from "./seed-catalog.json";
import type { Estimate } from "../db/schema";

/** The client's last paper estimate is «Tāme (424)» (07.12.2026): the panel continues the numbering. */
export const FIRST_NUMBER = 425;

// ------------------------------------------------------------------ rights

/** Estimates are HomeStory prices: whoever sees orders and money (owner, manager, viewer); staff never (D-42). */
export function canReadEstimates(s: Session | null | undefined): boolean {
  return !!s && can(s, "nav.orders") && seesMoney(s) && (s.role === "owner" || s.businesses.includes("homestory"));
}
export function canWriteEstimates(s: Session | null | undefined): boolean {
  return canReadEstimates(s) && (s!.role === "owner" || s!.role === "manager");
}
/** «Pašizmaksas aprēķins» (purchase prices, margin): the owner and people with the finance right. */
export function canSeeCost(s: Session | null | undefined): boolean {
  return !!s && (s.role === "owner" || can(s, "finance.read", { business: "homestory" }));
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
  if (!force && seededVersion === s.version) return 0;
  const rows = s.items.map((i) => ({ kind: i.kind, code: i.code, name: i.name, unit: i.unit, priceCents: i.price, costCents: i.cost, data: { ...i.data, seed: s.version }, sort: i.sort, origin: "seed" }));
  let n = 0;
  for (let k = 0; k < rows.length; k += 200) {
    const r = await db().insert(schema.estimateCatalog).values(rows.slice(k, k + 200)).onConflictDoNothing({ target: schema.estimateCatalog.code }).returning({ id: schema.estimateCatalog.id });
    n += r.length;
  }
  seededVersion = s.version;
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
export async function loadRules(): Promise<EstimateRules> {
  const [r] = await db().select().from(schema.estimateRules).where(eq(schema.estimateRules.key, RULES_KEY));
  return mergeRules(r?.rules as Parameters<typeof mergeRules>[0], DEFAULT_RULES);
}
/** The math agent's final rules (B-rules.json / D-rules.json merged): stored over the defaults. */
export async function saveRules(rules: Record<string, unknown>, note = ""): Promise<EstimateRules> {
  await db().insert(schema.estimateRules).values({ key: RULES_KEY, rules, note }).onConflictDoUpdate({ target: schema.estimateRules.key, set: { rules, note, updatedAt: new Date() } });
  return loadRules();
}

export async function calcContext(): Promise<{ rules: EstimateRules; catalog: CatalogItem[] }> {
  const [rules, catalog] = await Promise.all([loadRules(), loadCatalog()]);
  return { rules, catalog };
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
export async function computeEstimate(doc: EstimateDoc): Promise<EstimateResult> {
  const { rules, catalog } = await calcContext();
  return calcEstimate(doc, rules, catalog);
}

async function nextNumber(): Promise<number> {
  const [r] = await db().select({ n: sql<number | null>`max(${schema.estimates.number})` }).from(schema.estimates);
  return Math.max(FIRST_NUMBER, (r?.n ?? 0) + 1);
}

export type CreateInput = {
  doc?: EstimateDoc; source?: "manual" | "text" | "voice" | "telegram" | "duplicate"; sourceText?: string;
  contactId?: string | null; orderId?: string | null; dealId?: string | null; status?: EstimateStatus;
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
  const { rules, catalog } = await calcContext();
  for (let attempt = 0; attempt < 4; attempt++) {
    const number = await nextNumber();
    const doc = EstimateDoc.parse(structuredClone(input.doc ?? newDoc({}, rules)));
    doc.number = String(number);
    if (!doc.date) doc.date = ymd(new Date());
    if (!doc.payments.length) doc.payments = rules.paymentLabels.map((label) => ({ label, date: "", amount: null }));
    const link = await prefillClient(doc, input.contactId ?? null, input.orderId ?? null);
    const total = calcEstimate(doc, rules, catalog).totalWithDiscount;
    try {
      const [r] = await db().insert(schema.estimates).values({
        number, status: input.status ?? "draft", title: titleOf(doc), clientName: doc.client.name.slice(0, 160), doc, totalCents: total,
        contactId: link.contactId, orderId: input.orderId ?? null, dealId: input.dealId ?? link.dealId, source: input.source ?? "manual",
        sourceText: (input.sourceText ?? "").slice(0, 6000), createdBy: actor.id ?? null,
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
export async function saveEstimate(id: string, doc: EstimateDoc, rev: number, patch: { status?: EstimateStatus } = {}): Promise<Estimate> {
  const parsed = EstimateDoc.parse(doc);
  const total = (await computeEstimate(parsed)).totalWithDiscount;
  const [r] = await db().update(schema.estimates).set({
    doc: parsed, title: titleOf(parsed), clientName: parsed.client.name.slice(0, 160), totalCents: total, rev: sql`${schema.estimates.rev} + 1`,
    updatedAt: new Date(), ...(patch.status ? { status: patch.status } : {}),
  }).where(and(eq(schema.estimates.id, id), eq(schema.estimates.rev, rev))).returning();
  if (r) return r;
  throw new StaleEstimate(await getEstimate(id));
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
  return createEstimate({ doc, source: "duplicate", contactId: src.contactId, orderId: src.orderId, dealId: src.dealId }, actor);
}

/** Link to an order (and its client) — or unlink with null. Rights on the order are checked by the caller. */
export async function linkOrder(id: string, orderId: string | null): Promise<Estimate> {
  const e = await getEstimate(id);
  if (!orderId) {
    const [r] = await db().update(schema.estimates).set({ orderId: null, updatedAt: new Date(), rev: sql`${schema.estimates.rev} + 1` }).where(eq(schema.estimates.id, id)).returning();
    return r;
  }
  const doc = structuredClone(e.doc);
  const link = await prefillClient(doc, e.contactId, orderId);
  const total = (await computeEstimate(doc)).totalWithDiscount;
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
  const r = await computeEstimate(e.doc);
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
