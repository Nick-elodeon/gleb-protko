/**
 * Catalog of products and services of a business (rows 59, 5; SA F17): sources (site, price list, manual), candidates
 * found by the crawler or imported from a document, confirmation by a person, bulk edit, and the snapshot the composer
 * may use. A price is a FACT only on a confirmed (`active`) item; discount wording needs a confirmed old price AND an end date.
 * Status of `catalog_items.status`: candidate | active (confirmed) | hidden | gone. Extra fields live in `data`.
 */
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { withTx, mutate, type Actor } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import { fetchWeb, HTML_ACCEPT, robotsAllows, USER_AGENT } from "./net";
import { extractCatalogCandidates, extractSameOriginLinks, parseCatalogDocument, MAX_CATALOG_DOCUMENT_BYTES, parsePriceToCents, type CatalogCandidate } from "./catalog-parse";

export const CATALOG_LIMIT = 5000;
export const CRAWL_MAX_PAGES = 30;
const CRAWL_MAX_MS = 120_000;
const PRODUCTISH = /(?:product|produkt|prece|preces|\/p\/|\/item|shop|veikals|catalog|katalog|kategor|category|collection|uslug|pakalpoj|service)/iu;
const C = schema.catalogItems;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export type ItemData = { sku?: string | null; category?: string | null; oldPriceCents?: number | null; saleEndsAt?: string | null; availability?: string | null; method?: string };
export type CatalogItem = typeof C.$inferSelect;
const dataOf = (i: CatalogItem) => (i.data ?? {}) as ItemData;

// ------------------------------------------------------------------ sources

export async function listSources(business: Business) {
  return db().select().from(schema.catalogSources).where(eq(schema.catalogSources.business, business)).orderBy(desc(schema.catalogSources.createdAt));
}

export async function addSource(business: Business, input: { kind: "site" | "document" | "manual"; url?: string | null; title?: string }, actor: Actor) {
  let url: string | null = null;
  if (input.kind === "site") {
    try { const u = new URL(/^https?:\/\//iu.test(input.url ?? "") ? input.url! : `https://${input.url ?? ""}`); if (u.protocol !== "https:") throw new Error(); u.hash = ""; url = u.toString(); }
    catch { throw new UserError("Нужна ссылка на сайт по https, например https://shop.example.lv.", 422); }
  }
  const [row] = await db().insert(schema.catalogSources).values({ business, kind: input.kind, url, title: (input.title ?? url ?? "Источник").slice(0, 120), createdBy: actor.kind === "user" ? actor.id ?? null : null }).returning();
  return row;
}

async function itemTotal(business: Business) {
  const [r] = await db().select({ n: count() }).from(C).where(eq(C.business, business));
  return r?.n ?? 0;
}

/** Insert candidates (not confirmed). Existing url rows are left alone; rows without url are de-duplicated by name. */
export async function addCandidates(business: Business, sourceId: string | null, list: CatalogCandidate[]): Promise<{ added: number; skipped: number }> {
  let room = Math.max(0, CATALOG_LIMIT - (await itemTotal(business)));
  let added = 0, skipped = 0;
  const names = new Set((await db().select({ t: C.title }).from(C).where(and(eq(C.business, business), sql`${C.url} is null`))).map((r) => r.t.toLowerCase()));
  for (const c of list) {
    if (room <= 0) { skipped++; continue; }
    if (!c.url && names.has(c.name.toLowerCase())) { skipped++; continue; }
    const data: ItemData = { sku: c.sku, category: c.category, oldPriceCents: c.oldPriceCents, availability: c.availability, method: c.method };
    const res = await db().insert(C).values({
      business, sourceId, url: c.url, title: c.name, priceText: c.priceCents === null ? null : (c.priceCents / 100).toFixed(2), priceCents: c.priceCents, currency: c.currency,
      imageUrl: c.imageUrls[0] ?? null, status: "candidate", data: data as Record<string, unknown>, checkedAt: new Date(),
    }).onConflictDoNothing().returning({ id: C.id });
    if (res.length) { added++; room--; if (!c.url) names.add(c.name.toLowerCase()); } else skipped++;
  }
  return { added, skipped };
}

// ------------------------------------------------------------------ crawler (job `catalog.crawl`)

export type CrawlResult = { pages: number; found: number; added: number; complete: boolean; reason: string | null };

/**
 * One brand site, https, same origin: robots.txt first (blocked → nothing fetched), then the start page, sitemap seeds and
 * links, product-looking paths first. ≤30 pages, ≤2 minutes, one request a second. Candidates only.
 */
export async function crawlSite(business: Business, siteUrl: string, o: { sourceId?: string | null; delayMs?: number; maxPages?: number; maxMs?: number } = {}): Promise<CrawlResult> {
  const start = new URL(siteUrl);
  const origin = start.origin;
  const maxPages = Math.min(o.maxPages ?? CRAWL_MAX_PAGES, CRAWL_MAX_PAGES);
  const deadline = Date.now() + Math.min(o.maxMs ?? CRAWL_MAX_MS, CRAWL_MAX_MS);
  const delay = o.delayMs ?? 1000;
  const result: CrawlResult = { pages: 0, found: 0, added: 0, complete: false, reason: null };
  let robots = "";
  try {
    const r = await fetchWeb(new URL("/robots.txt", origin).href, { accept: /^text\//iu, maxBytes: 300_000 });
    if (r.status === 200) robots = r.text();
    else if (r.status !== 404 && r.status !== 410) return { ...result, reason: "Не удалось прочитать robots.txt — обход не начат." };
  } catch { return { ...result, reason: "Не удалось прочитать robots.txt — обход не начат." }; }
  if (/content-signal\s*:[^\n]*ai-input\s*=\s*no/iu.test(robots)) return { ...result, reason: "Сайт запретил использовать страницы для ИИ (robots.txt)." };
  const allowed = (u: string) => { const p = new URL(u); return robotsAllows(robots, p.pathname + p.search, USER_AGENT); };
  if (!allowed(start.href)) return { ...result, reason: "robots.txt запрещает обход этого сайта." };

  const seen = new Set<string>([start.href]), high: string[] = [], low: string[] = [];
  const push = (u: string) => { if (seen.has(u) || seen.size > 2000) return; seen.add(u); (PRODUCTISH.test(new URL(u).pathname) ? high : low).push(u); };
  const all: CatalogCandidate[] = [];
  const readSitemap = async (u: string, depth: number): Promise<void> => {
    if (depth > 1 || Date.now() >= deadline || !allowed(u)) return;
    try {
      const r = await fetchWeb(u, { accept: /xml|text\//iu, maxBytes: 1_000_000 });
      if (r.status !== 200) return;
      const body = r.text();
      const locs = [...body.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/giu)].map((m) => m[1]!.replace(/&amp;/gu, "&"));
      if (/<sitemapindex/iu.test(body)) { const child = locs.find((x) => { try { return new URL(x).origin === origin; } catch { return false; } }); if (child) await readSitemap(child, depth + 1); return; }
      for (const l of locs.slice(0, 200)) { try { const n = new URL(l); if (n.protocol === "https:" && n.origin === origin) { n.hash = ""; push(n.href); } } catch { /* skip */ } }
    } catch { /* a missing sitemap is normal */ }
  };
  const sitemap = [...robots.matchAll(/^\s*sitemap\s*:\s*(\S+)/gimu)].map((m) => m[1]!).find((v) => { try { return new URL(v).origin === origin; } catch { return false; } }) ?? new URL("/sitemap.xml", origin).href;
  let current: string | undefined = start.href, first = true, mapRead = false;
  while (current) {
    if (Date.now() >= deadline) { result.reason = "Закончилось время обхода."; break; }
    if (result.pages >= maxPages) { result.reason = `Обход остановлен на ${maxPages} страницах.`; break; }
    if (!first && delay > 0) await new Promise((r) => setTimeout(r, delay));
    first = false;
    try {
      const page = await fetchWeb(current, { accept: HTML_ACCEPT, maxBytes: 2_000_000 });
      result.pages++;
      if (page.ok && !/(?:^|[,\s])noindex(?:$|[,\s])/iu.test(page.headers["x-robots-tag"] ?? "")) {
        const html = page.text();
        all.push(...extractCatalogCandidates(html, page.finalUrl).slice(0, 60));
        for (const l of extractSameOriginLinks(html, page.finalUrl, origin)) if (allowed(l)) push(l);
      }
    } catch { result.pages++; }
    if (!mapRead) { mapRead = true; await readSitemap(sitemap, 0); }
    current = high.shift() ?? low.shift();
  }
  result.found = all.length;
  result.complete = !result.reason;
  const r = await addCandidates(business, o.sourceId ?? null, all.slice(0, 500));
  result.added = r.added;
  return result;
}

/** Job body: crawl a `site` source and record the outcome on the source row. */
export async function runCatalogCrawl(sourceId: string, o: { delayMs?: number } = {}): Promise<CrawlResult | null> {
  const [src] = await db().select().from(schema.catalogSources).where(eq(schema.catalogSources.id, sourceId));
  if (!src || src.kind !== "site" || !src.url) return null;
  await db().update(schema.catalogSources).set({ status: "crawling", error: null }).where(eq(schema.catalogSources.id, sourceId));
  try {
    const res = await crawlSite(src.business, src.url, { sourceId, delayMs: o.delayMs });
    const [n] = await db().select({ n: count() }).from(C).where(eq(C.sourceId, sourceId));
    await db().update(schema.catalogSources).set({ status: res.pages && !res.added && res.reason && !res.found ? "failed" : "done", error: res.reason, itemCount: n?.n ?? 0, lastCrawledAt: new Date() }).where(eq(schema.catalogSources.id, sourceId));
    return res;
  } catch (e) {
    await db().update(schema.catalogSources).set({ status: "failed", error: "Обход не удался: " + (e as Error).message.slice(0, 200) }).where(eq(schema.catalogSources.id, sourceId));
    return null;
  }
}

// ------------------------------------------------------------------ document import

export async function importDocument(business: Business, text: string, actor: Actor, title = "Прайс-лист") {
  if (Buffer.byteLength(text) > MAX_CATALOG_DOCUMENT_BYTES) throw new UserError("Документ больше 1 МБ — разделите его на части.", 422);
  const parsed = parseCatalogDocument(text);
  if (!parsed.items.length) throw new UserError("В документе не нашли ни одной позиции. Нужны строки вида «Название — 12,50 €» или таблица с колонками название и цена.", 422);
  const src = await addSource(business, { kind: "document", title }, actor);
  const r = await addCandidates(business, src.id, parsed.items);
  await db().update(schema.catalogSources).set({ status: "done", itemCount: r.added, lastCrawledAt: new Date() }).where(eq(schema.catalogSources.id, src.id));
  return { sourceId: src.id, rows: parsed.items.length, added: r.added, skipped: parsed.skipped + r.skipped, truncated: parsed.truncated };
}

// ------------------------------------------------------------------ items: list, confirm, bulk edit

export async function listItems(business: Business, o: { status?: string; q?: string; limit?: number } = {}) {
  const conds = [eq(C.business, business)];
  if (o.status && o.status !== "all") conds.push(eq(C.status, o.status));
  if (o.q?.trim()) conds.push(sql`${C.title} ilike ${"%" + o.q.trim().replace(/[%_]/gu, "") + "%"}`);
  return db().select().from(C).where(and(...conds)).orderBy(asc(C.status), desc(C.updatedAt)).limit(Math.min(o.limit ?? 300, 1000));
}

export async function catalogCounts(business: Business) {
  const rows = await db().select({ status: C.status, n: count() }).from(C).where(eq(C.business, business)).groupBy(C.status);
  const priced = await db().select({ n: count() }).from(C).where(and(eq(C.business, business), eq(C.status, "active"), sql`${C.priceCents} is not null`));
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  return { candidate: by.candidate ?? 0, active: by.active ?? 0, hidden: by.hidden ?? 0, gone: by.gone ?? 0, activePriced: priced[0]?.n ?? 0 };
}

export const ItemPatch = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  status: z.enum(["candidate", "active", "hidden", "gone"]).optional(),
  price: z.union([z.string(), z.number(), z.null()]).optional(),
  oldPrice: z.union([z.string(), z.number(), z.null()]).optional(),
  saleEndsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Дата вида 2026-12-31.").nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
  url: z.string().trim().url().max(2000).nullable().optional(),
});
export type ItemPatchInput = z.infer<typeof ItemPatch>;

function applyPatch(item: CatalogItem, p: ItemPatchInput) {
  const data: ItemData = { ...dataOf(item) };
  const set: Partial<typeof C.$inferInsert> = {};
  if (p.title !== undefined) set.title = p.title;
  if (p.status !== undefined) set.status = p.status;
  if (p.url !== undefined) { if (p.url && new URL(p.url).protocol !== "https:") throw new UserError("Ссылка на товар — только https.", 422); set.url = p.url; }
  if (p.price !== undefined) {
    const cents = p.price === null || p.price === "" ? null : parsePriceToCents(p.price);
    if (p.price !== null && p.price !== "" && cents === null) throw new UserError("Цена не распознана: напишите, например, 12,50.", 422);
    set.priceCents = cents; set.priceText = cents === null ? null : (cents / 100).toFixed(2);
  }
  if (p.oldPrice !== undefined) {
    const cents = p.oldPrice === null || p.oldPrice === "" ? null : parsePriceToCents(p.oldPrice);
    if (p.oldPrice !== null && p.oldPrice !== "" && cents === null) throw new UserError("Старая цена не распознана.", 422);
    data.oldPriceCents = cents;
  }
  if (p.saleEndsAt !== undefined) data.saleEndsAt = p.saleEndsAt;
  if (p.category !== undefined) data.category = p.category;
  const price = set.priceCents !== undefined ? set.priceCents : item.priceCents;
  if (data.oldPriceCents != null && (price == null || data.oldPriceCents <= price)) data.oldPriceCents = null;
  set.data = data as Record<string, unknown>;
  return set;
}

export async function updateItem(id: string, business: Business, patch: unknown, actor: Actor) {
  if (!UUID.test(id)) throw new UserError("Позиция не найдена.", 409);
  const p = ItemPatch.parse(patch);
  const [item] = await db().select().from(C).where(and(eq(C.id, id), eq(C.business, business)));
  if (!item) throw new UserError("Позиция не найдена: возможно, её уже удалили.", 409);
  const set = applyPatch(item, p);
  return withTx(async (tx) => {
    const [row] = await tx.update(C).set({ ...set, updatedAt: new Date() }).where(eq(C.id, id)).returning();
    await mutate(tx, { entityType: "catalog_item", entityId: id, actor, changes: { ...(p.status ? { status: [item.status, p.status] as [unknown, unknown] } : {}), ...(set.priceCents !== undefined ? { priceCents: [item.priceCents, set.priceCents] as [unknown, unknown] } : {}) } });
    return row;
  });
}

/** Bulk edit (up to 500 ids): the same patch for each; status changes are the usual use («подтвердить все»). */
export async function bulkUpdate(business: Business, ids: string[], patch: unknown, actor: Actor) {
  const p = ItemPatch.pick({ status: true, category: true }).parse(patch);
  const list = ids.filter((i) => UUID.test(i)).slice(0, 500);
  if (!list.length) throw new UserError("Не выбрано ни одной позиции.", 422);
  const items = await db().select().from(C).where(and(eq(C.business, business), inArray(C.id, list)));
  await withTx(async (tx) => {
    for (const it of items) await tx.update(C).set({ ...applyPatch(it, p), updatedAt: new Date() }).where(eq(C.id, it.id));
    await mutate(tx, { entityType: "catalog_item", entityId: items[0]?.id ?? list[0]!, actor, changes: { bulk: [null, `${items.length}: ${JSON.stringify(p)}`] } });
  });
  return { updated: items.length };
}

export async function addManualItem(business: Business, input: { title: string; price?: string | number | null; url?: string | null; category?: string | null }, actor: Actor) {
  if ((await itemTotal(business)) >= CATALOG_LIMIT) throw new UserError(`В каталоге уже ${CATALOG_LIMIT} позиций — это предел.`, 409);
  const base: CatalogItem = { id: "", business, sourceId: null, url: null, title: input.title, priceText: null, priceCents: null, currency: "EUR", imageUrl: null, imageAssetId: null, status: "active", data: {}, checkedAt: null, createdAt: new Date(), updatedAt: new Date() };
  const set = applyPatch(base, { title: input.title.trim().slice(0, 160), price: input.price ?? null, url: input.url ?? null, category: input.category ?? null, status: "active" });
  const [row] = await db().insert(C).values({ business, title: input.title.trim().slice(0, 160), currency: "EUR", ...set }).returning();
  void actor;
  return row;
}

export async function removeItems(business: Business, ids: string[]) {
  const list = ids.filter((i) => UUID.test(i)).slice(0, 500);
  if (list.length) await db().delete(C).where(and(eq(C.business, business), inArray(C.id, list)));
  return { removed: list.length };
}

// ------------------------------------------------------------------ what the composer may use

export type CatalogContext = { capturedAt: string; items: { name: string; url?: string; category?: string; currency: string; priceCents?: number; oldPriceCents?: number; saleEndsAt?: string; discountPercent?: number }[] };
const plain = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const stems = (v: string) => new Set(plain(v).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3).map((w) => (w.length > 5 ? w.slice(0, -2) : w)));
const urlKey = (v: string) => { try { const u = new URL(v); return `${u.hostname.replace(/^www\./u, "")}${u.pathname.replace(/\/+$/u, "")}`.toLowerCase(); } catch { return ""; } };

/** Confirmed items ranked by how well they fit the request (a product linked in the request first), at most 20. Pure. */
export function buildCatalogContext(rows: CatalogItem[], requestText: string, now = new Date()): CatalogContext | undefined {
  const words = stems(requestText);
  const linked = new Set((requestText.match(/https?:\/\/[^\s<>"']+/giu) ?? []).map((u) => urlKey(u.replace(/[),.;!?]+$/u, ""))).filter(Boolean));
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const score = (i: CatalogItem) => {
    let s = i.url && linked.has(urlKey(i.url)) ? 1000 : 0;
    for (const w of stems(i.title)) if (words.has(w)) s += 10;
    const cat = dataOf(i).category;
    if (cat) for (const w of stems(cat)) if (words.has(w)) s += 4;
    return s + (i.priceCents !== null ? 1 : 0);
  };
  const items: CatalogContext["items"] = [];
  const ranked = rows.filter((r) => r.status === "active" && !/out[ _-]?of[ _-]?stock|sold[ _-]?out/iu.test(dataOf(r).availability ?? ""))
    .map((r, idx) => ({ r, idx, s: score(r) })).sort((a, b) => b.s - a.s || a.idx - b.idx);
  for (const { r } of ranked) {
    const d = dataOf(r);
    const ends = d.saleEndsAt ? Date.parse(`${d.saleEndsAt}T00:00:00Z`) : null;
    const expired = ends !== null && ends < today;
    const sale = r.priceCents !== null && d.oldPriceCents != null && d.oldPriceCents > r.priceCents && ends !== null && !expired;
    items.push({
      name: r.title.slice(0, 160), ...(r.url ? { url: r.url } : {}), ...(d.category ? { category: d.category } : {}), currency: r.currency ?? "EUR",
      ...(r.priceCents !== null && !expired ? { priceCents: r.priceCents } : {}),
      ...(sale ? { oldPriceCents: d.oldPriceCents!, saleEndsAt: d.saleEndsAt!, discountPercent: Math.min(99, Math.max(1, Math.round((1 - r.priceCents! / d.oldPriceCents!) * 100))) } : {}),
    });
    if (items.length >= 20) break;
  }
  return items.length ? { capturedAt: now.toISOString(), items } : undefined;
}

export async function catalogContextFor(business: Business, requestText: string) {
  const rows = await db().select().from(C).where(and(eq(C.business, business), eq(C.status, "active"))).orderBy(desc(C.updatedAt)).limit(400);
  return buildCatalogContext(rows, requestText);
}
