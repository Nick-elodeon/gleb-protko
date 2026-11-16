/**
 * Pure catalog parsers (package B; ported from Social Assist `catalog-extract`, `catalog-document`, `catalog-context`):
 * product candidates from a page (JSON-LD Product, OpenGraph product tags), same-origin links for the crawler, rows of a
 * pasted price list. Nothing here is a fact until a person confirms the item. No network, no DB.
 */
import { cleanText } from "./evidence";

export type CatalogCandidate = {
  name: string; url: string | null; sku: string | null; category: string | null; currency: string;
  priceCents: number | null; oldPriceCents: number | null; availability: string | null; imageUrls: string[];
  method: "json-ld" | "opengraph" | "document" | "manual";
};

/** "12,99", "1 299.00", "1.299,00", "€12.99" → cents. Ambiguous or negative → null. */
export function parsePriceToCents(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) && raw >= 0 && raw <= 1_000_000 ? Math.round(raw * 100) : null;
  if (typeof raw !== "string") return null;
  let value = raw.replace(/[^\d.,\s]/gu, "").replace(/\s+/gu, "");
  if (!/\d/u.test(value)) return null;
  const at = Math.max(value.lastIndexOf(","), value.lastIndexOf("."));
  const tail = at >= 0 ? value.length - at - 1 : 0;
  value = at >= 0 && tail >= 1 && tail <= 2 ? `${value.slice(0, at).replace(/[.,]/gu, "")}.${value.slice(at + 1)}` : value.replace(/[.,]/gu, "");
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? Math.round(n * 100) : null;
}

const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/gu, " ").slice(0, max) : null);
function absoluteHttps(value: unknown, base: string) {
  const raw = str(value, 2000);
  if (!raw) return null;
  try { const u = new URL(raw, base); if (u.protocol !== "https:" || u.username || u.password) return null; u.hash = ""; return u.href; } catch { return null; }
}
const currencyOf = (v: unknown) => { const c = str(v, 3)?.toUpperCase(); return c && /^[A-Z]{3}$/u.test(c) ? c : null; };
const typeList = (r: Record<string, unknown>) => (Array.isArray(r["@type"]) ? r["@type"] : [r["@type"]]).filter((t): t is string => typeof t === "string").map((t) => t.replace(/^.*[/#]/u, ""));
const imagesOf = (v: unknown, base: string) => (Array.isArray(v) ? v : [v]).map((i) => absoluteHttps(typeof i === "object" && i ? (i as Record<string, unknown>).url : i, base)).filter((i): i is string => Boolean(i)).slice(0, 6);

function offerFacts(offers: unknown, depth = 0): { price: number | null; old: number | null; currency: string | null; availability: string | null; url: unknown } {
  const empty = { price: null, old: null, currency: null, availability: null, url: undefined };
  const list = (Array.isArray(offers) ? offers : [offers]).filter((o): o is Record<string, unknown> => Boolean(o) && typeof o === "object");
  if (!list.length || depth > 2) return empty;
  const first = list[0]!;
  if (first.offers && depth < 2) return offerFacts(first.offers, depth + 1);
  let price: number | null = null, old: number | null = null;
  const specs = (Array.isArray(first.priceSpecification) ? first.priceSpecification : [first.priceSpecification]).filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === "object");
  for (const s of specs) {
    const cents = parsePriceToCents(s.price);
    if (/list|strikethrough|msrp|srp/u.test(String(s.priceType ?? "").toLowerCase())) old = cents; else if (price === null) price = cents;
  }
  // A range (AggregateOffer low != high) is a category, not one price.
  if (price === null) price = parsePriceToCents(first.price ?? (first.lowPrice !== undefined && first.lowPrice === first.highPrice ? first.lowPrice : undefined));
  return {
    price, old: old !== null && price !== null && old > price ? old : null, currency: currencyOf(first.priceCurrency ?? specs[0]?.priceCurrency),
    availability: str(first.availability, 80)?.replace(/^.*[/#]/u, "") ?? null, url: first.url,
  };
}

function productsFromJsonLd(value: unknown, base: string, out: CatalogCandidate[], depth = 0) {
  if (depth > 6 || !value || typeof value !== "object" || out.length >= 60) return;
  if (Array.isArray(value)) { for (const i of value.slice(0, 200)) productsFromJsonLd(i, base, out, depth + 1); return; }
  const r = value as Record<string, unknown>;
  if (r["@graph"]) productsFromJsonLd(r["@graph"], base, out, depth + 1);
  if (r.itemListElement) productsFromJsonLd((Array.isArray(r.itemListElement) ? r.itemListElement : [r.itemListElement]).map((e) => (e && typeof e === "object" && (e as Record<string, unknown>).item ? (e as Record<string, unknown>).item : e)), base, out, depth + 1);
  if (!typeList(r).some((t) => t === "Product" || t === "ProductGroup")) return;
  const name = str(r.name, 160);
  if (!name) return;
  const f = offerFacts(r.offers);
  out.push({
    name, url: absoluteHttps(r.url ?? f.url, base), sku: str(r.sku ?? r.mpn, 60),
    category: str(typeof r.category === "object" && r.category ? (r.category as Record<string, unknown>).name : r.category, 80),
    currency: f.currency ?? "EUR", priceCents: f.price, oldPriceCents: f.old, availability: f.availability, imageUrls: imagesOf(r.image, base), method: "json-ld",
  });
}

/** Product candidates on one HTML page: schema.org Product JSON-LD first, then OpenGraph product tags. */
export function extractCatalogCandidates(html: string, pageUrl: string): CatalogCandidate[] {
  const found: CatalogCandidate[] = [];
  for (const m of [...html.matchAll(/<script\b[^>]*type\s*=\s*(["'])application\/ld\+json\1[^>]*>([\s\S]*?)<\/script\s*>/giu)].slice(0, 20)) {
    try { productsFromJsonLd(JSON.parse(m[2]), pageUrl, found); } catch { /* invalid JSON-LD is skipped */ }
  }
  if (found.length) {
    const seen = new Set<string>();
    return found.filter((i) => { const k = (i.url ?? i.sku ?? i.name).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  }
  const metas = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/giu)) {
    const a = new Map([...m[0].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map((x) => [x[1].toLowerCase(), x[2] ?? x[3] ?? ""] as const));
    const key = (a.get("property") ?? a.get("name") ?? "").toLowerCase();
    if (key && a.get("content") && !metas.has(key)) metas.set(key, a.get("content")!);
  }
  const amount = metas.get("product:price:amount") ?? metas.get("og:price:amount");
  if (((metas.get("og:type") ?? "").toLowerCase().startsWith("product") || amount) && metas.get("og:title")) {
    const price = parsePriceToCents(amount), standard = parsePriceToCents(metas.get("product:original_price:amount"));
    return [{
      name: cleanText(metas.get("og:title"), 160)!, url: absoluteHttps(metas.get("og:url"), pageUrl) ?? absoluteHttps(pageUrl, pageUrl), sku: str(metas.get("product:retailer_item_id"), 60),
      category: str(metas.get("product:category"), 80), currency: currencyOf(metas.get("product:price:currency") ?? metas.get("og:price:currency")) ?? "EUR",
      priceCents: price, oldPriceCents: price !== null && standard !== null && standard > price ? standard : null, availability: str(metas.get("product:availability"), 80),
      imageUrls: imagesOf(metas.get("og:image"), pageUrl), method: "opengraph",
    }];
  }
  return [];
}

const SKIP_PATH = /\.(?:jpe?g|png|gif|webp|svg|ico|pdf|zip|css|js|json|xml|mp4|mp3|woff2?)$/iu;
/** Same-origin https links of a page without fragments and tracking / sensitive query keys. */
export function extractSameOriginLinks(html: string, pageUrl: string, origin: string, limit = 200): string[] {
  const links = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/giu)) {
    if (links.size >= limit) break;
    const href = (m[1] ?? m[2] ?? "").trim();
    if (!href || /^(?:mailto|tel|javascript):/iu.test(href)) continue;
    try {
      const u = new URL(href, pageUrl);
      if (u.protocol !== "https:" || u.origin !== origin || u.username || u.password || SKIP_PATH.test(u.pathname)) continue;
      u.hash = "";
      for (const k of [...u.searchParams.keys()]) if (/^(?:utm_.+|fbclid|gclid|msclkid|_ga)$/iu.test(k) || /(?:token|key|password|secret|session|signature|auth|email)/iu.test(k)) u.searchParams.delete(k);
      if (u.href.length <= 2000) links.add(u.href);
    } catch { /* ignore */ }
  }
  return [...links];
}

// ------------------------------------------------------------------ pasted price list

export const MAX_CATALOG_DOCUMENT_BYTES = 1_000_000;
const MAX_ROWS = 1000;
export type DocumentItem = CatalogCandidate & { row: number };
const HEADERS: Record<string, RegExp> = {
  name: /^(?:name|title|product|item|название|наименование|товар|продукт|nosaukums|prece|produkts)$/iu,
  oldPrice: /^(?:old[ _-]?price|was|regular[ _-]?price|старая[ _-]?цена|цена[ _-]?до|vec[āa][ _-]?cena)$/iu,
  price: /^(?:price|cost|sale[ _-]?price|цена|стоимость|cena|akcijas[ _-]?cena)$/iu,
  sku: /^(?:sku|code|article|артикул|код|kods|artikuls)$/iu,
  category: /^(?:category|section|группа|категория|раздел|kategorija|sadaļa|sadala)$/iu,
  url: /^(?:url|link|href|ссылка|saite)$/iu,
  currency: /^(?:currency|валюта|valūta|valuta)$/iu,
};
function splitLine(line: string, d: string) {
  if (d !== "," && d !== ";") return line.split(d).map((c) => c.trim());
  const cells: string[] = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (ch === d && !q) { cells.push(cur.trim()); cur = ""; } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}
function delimiterOf(lines: string[]) {
  let best = "", score = 0;
  for (const c of ["\t", ";", "|", ","]) {
    const min = Math.min(...lines.slice(0, 5).map((l) => splitLine(l, c).length - 1));
    const s = min * (c === "," ? 0.9 : 1);
    if (min >= 1 && s > score) { best = c; score = s; }
  }
  return best;
}
const clean = (v: string | undefined, max: number) => { const t = v?.replace(/\s+/gu, " ").trim().replace(/^["'`*_]+|["'`*_]+$/gu, "").trim(); return t ? t.slice(0, max) : null; };

/** Rows of a pasted / uploaded txt, md or csv price list. Rows without a name are skipped, never guessed. */
export function parseCatalogDocument(source: string): { items: DocumentItem[]; skipped: number; truncated: boolean } {
  const lines = source.replace(/^﻿/u, "").split(/\r?\n/u).map((l) => l.trim()).filter((l) => l && !/^[-=|:\s+]{3,}$/u.test(l) && !/^#{1,6}\s/u.test(l));
  const items: DocumentItem[] = []; let skipped = 0, truncated = false;
  if (!lines.length) return { items, skipped, truncated };
  const push = (i: Omit<DocumentItem, "method" | "imageUrls" | "availability">, row: number) => { if (items.length >= MAX_ROWS) { truncated = true; return; } items.push({ ...i, imageUrls: [], availability: null, method: "document", row }); };
  const d = delimiterOf(lines);
  if (d) {
    const rows = lines.map((l) => splitLine(d === "|" ? l.replace(/^\||\|$/gu, "") : l, d));
    const index: Partial<Record<keyof typeof HEADERS, number>> = {};
    rows[0]!.forEach((cell, pos) => { for (const [k, re] of Object.entries(HEADERS)) if (index[k as keyof typeof HEADERS] === undefined && re.test(cell.trim())) index[k as keyof typeof HEADERS] = pos; });
    const hasHeader = index.name !== undefined;
    (hasHeader ? rows.slice(1) : rows).forEach((cells, off) => {
      const at = (k: keyof typeof HEADERS, fb?: number) => cells[index[k] ?? fb ?? -1];
      const name = clean(at("name", hasHeader ? undefined : 0), 160);
      if (!name || /^\d[\d\s.,]*$/u.test(name)) { skipped++; return; }
      const price = parsePriceToCents(at("price", hasHeader ? undefined : 1)), old = parsePriceToCents(at("oldPrice"));
      const cur = at("currency")?.trim().toUpperCase();
      let url: string | null = null; try { const u = new URL(at("url") ?? ""); url = u.protocol === "https:" ? u.href : null; } catch { /* none */ }
      push({ name, sku: clean(at("sku"), 60), category: clean(at("category"), 80), url, currency: cur && /^[A-Z]{3}$/u.test(cur) ? cur : "EUR", priceCents: price, oldPriceCents: price !== null && old !== null && old > price ? old : null, row: off + (hasHeader ? 2 : 1) }, off + (hasHeader ? 2 : 1));
    });
    return { items, skipped, truncated };
  }
  lines.forEach((line, off) => {
    const stripped = line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/u, "").trim();
    const m = /^(.{2,}?)\s*(?:[-–—:|])\s*(.*?\d[\d\s.,]*\s*(?:€|eur)?)\s*$/iu.exec(stripped);
    const prices = m ? [...m[2]!.matchAll(/\d[\d\s]*[.,]?\d*/gu)].map((t) => parsePriceToCents(t[0]!)).filter((v): v is number => v !== null) : [];
    const name = m ? clean(m[1], 160) : null;
    if (m && name && prices.length && !/^\d[\d\s.,]*$/u.test(name)) {
      const price = prices.at(-1)!;
      push({ name, sku: null, category: null, url: null, currency: "EUR", priceCents: price, oldPriceCents: prices.length > 1 && prices[0]! > price ? prices[0]! : null, row: off + 1 }, off + 1);
    } else if (line.length >= 2 && line.length <= 160 && !/[.!?]$/u.test(line)) push({ name: line, sku: null, category: null, url: null, currency: "EUR", priceCents: null, oldPriceCents: null, row: off + 1 }, off + 1);
    else skipped++;
  });
  return { items, skipped, truncated };
}
