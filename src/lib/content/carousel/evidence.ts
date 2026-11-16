/**
 * Pure parsers of web pages for the studio (package B; ported from Social Assist `product-page-evidence`,
 * `brand-site-profile`). No network, no DB: the caller fetches through `safeFetch` and passes the text. Everything
 * extracted is `extracted-unverified` — a fact only after a person confirms it.
 */

export type ProductPageEvidence = {
  sourceUrl: string;
  evidenceStatus: "extracted-unverified";
  title: string | null;
  titleSource: "json-ld" | "open-graph" | "document-title" | null;
  description: string | null;
  descriptionSource: "json-ld" | "open-graph" | "meta-description" | null;
  images: string[];
  imageSource: "json-ld" | "open-graph" | "html-image" | null;
  offers: Array<{ price: string | null; currency: string | null; availability: string | null; source?: "json-ld" | "meta-description" }>;
};

export const MAX_PAGE_BYTES = 2_000_000;

function decodeEntities(value: string) {
  return value.replace(/&(?:amp|quot|apos|lt|gt|nbsp);|&#(?:x[\da-f]{1,6}|\d{1,7});/giu, (entity) => {
    const named: Record<string, string> = { "&amp;": "&", "&quot;": '"', "&apos;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " " };
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
    const numeric = entity.match(/^&#(x[\da-f]+|\d+);$/iu)?.[1];
    if (!numeric) return entity;
    const cp = numeric[0].toLowerCase() === "x" ? Number.parseInt(numeric.slice(1), 16) : Number.parseInt(numeric, 10);
    return Number.isSafeInteger(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
}
export const cleanText = (value: unknown, limit = 2_000) => decodeEntities(String(value ?? "").replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim()).slice(0, limit) || null;

function attributes(tag: string) {
  const values = new Map<string, string>();
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gu)) values.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
  return values;
}
function metaValues(html: string) {
  const values = new Map<string, string>();
  for (const m of html.matchAll(/<meta\b[^>]*>/giu)) {
    const a = attributes(m[0]);
    const key = a.get("property") ?? a.get("name") ?? a.get("itemprop");
    const content = a.get("content");
    if (key && content && !values.has(key.toLowerCase())) values.set(key.toLowerCase(), content);
  }
  return values;
}
function jsonLd(html: string): unknown[] {
  const out: unknown[] = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*(["'])application\/ld\+json\1[^>]*>([\s\S]*?)<\/script\s*>/giu)) {
    try { out.push(JSON.parse(m[2])); } catch { /* malformed third-party JSON-LD is optional */ }
  }
  return out;
}
const typesOf = (n: Record<string, unknown>) => (Array.isArray(n["@type"]) ? n["@type"] : [n["@type"]]).filter((t): t is string => typeof t === "string").map((t) => t.replace(/^.*[/#]/u, ""));
function nodesOfType(value: unknown, wanted: (t: string) => boolean): Record<string, unknown>[] {
  const queue: unknown[] = Array.isArray(value) ? [...value] : [value];
  const found: Record<string, unknown>[] = [];
  let visited = 0;
  while (queue.length && visited < 1_000) {
    const item = queue.shift(); visited++;
    if (!item || typeof item !== "object") continue;
    if (Array.isArray(item)) { queue.push(...item); continue; }
    const node = item as Record<string, unknown>;
    if (typesOf(node).some(wanted)) found.push(node);
    for (const k of ["@graph", "@list", "itemListElement", "item"]) if (node[k]) queue.push(node[k]);
  }
  return found;
}
function httpUrl(value: unknown, base: string): string | null {
  const candidate = typeof value === "string" ? decodeEntities(value) : value && typeof value === "object" && typeof (value as { url?: unknown }).url === "string" ? (value as { url: string }).url : "";
  if (!candidate) return null;
  try {
    const url = new URL(candidate, base);
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.toString() : null;
  } catch { return null; }
}
function likelyProductImage(url: string) {
  const path = new URL(url).pathname.toLowerCase();
  if (/(?:^|[/_-])(?:logo|icons?|flags?|tracking|pixel|avatar|footer|payment|badge|seal)(?:[/_-]|\.|$)/u.test(path)) return false;
  const ext = path.match(/\.([a-z0-9]+)$/u)?.[1];
  return !ext || ["jpg", "jpeg", "png", "webp"].includes(ext);
}
const imageUrls = (values: unknown[], base: string) => [...new Set(values.map((v) => httpUrl(v, base)).filter((v): v is string => Boolean(v)).filter(likelyProductImage))].slice(0, 8);
function amount(value: unknown) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const n = String(value).trim().replace(",", ".");
  return /^\d+(?:\.\d{1,4})?$/u.test(n) ? n : null;
}

function htmlImages(html: string, base: string, title: string | null) {
  const out: { url: string; score: number; order: number }[] = [];
  let order = 0;
  const tokens = new Set((title ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 2));
  for (const m of html.matchAll(/<(?:img|source)\b[^>]*>/giu)) {
    const a = attributes(m[0]);
    const w = Number(a.get("width")), h = Number(a.get("height"));
    if ((Number.isFinite(w) && w > 0 && w <= 2) || (Number.isFinite(h) && h > 0 && h <= 2)) continue;
    const alt = decodeEntities(a.get("alt") ?? "").replace(/\s+/gu, " ").trim();
    if (/\b(?:logo|icon|flag|pixel|tracking|avatar|placeholder)\b/iu.test(alt)) continue;
    const raw = [a.get("src"), a.get("data-src"), a.get("data-original"), a.get("data-lazy-src")].filter((v): v is string => Boolean(v));
    for (const set of [a.get("srcset"), a.get("data-srcset")]) if (set) raw.push(...set.split(/,\s*/u).map((e) => e.trim().split(/\s+/u)[0]).filter(Boolean));
    const overlap = [...tokens].filter((t) => alt.toLowerCase().includes(t)).length;
    for (const c of raw) {
      const url = httpUrl(c, base);
      if (!url) continue;
      const p = new URL(url);
      if (/\.svg$/iu.test(p.pathname) || !likelyProductImage(url)) continue;
      const imageLike = /\.(?:jpe?g|png|webp)(?:$|[?#])/iu.test(p.pathname + p.search) || /\/(?:uploads|products?|catalog|media|images)(?:\/|[-_.])/iu.test(p.pathname);
      if (!alt && !imageLike) continue;
      out.push({ url, score: (alt ? 10 : 0) + overlap, order: order++ });
    }
  }
  return [...new Map(out.sort((a, b) => b.score - a.score || a.order - b.order).map((i) => [i.url, i])).values()].slice(0, 8).map((i) => i.url);
}

/** Parse metadata of a product page from HTML the caller already fetched. */
export function parseProductPageEvidence(html: string, sourceUrl: string): ProductPageEvidence {
  if (Buffer.byteLength(html) > MAX_PAGE_BYTES) throw new Error("PRODUCT_PAGE_TOO_LARGE");
  const page = new URL(sourceUrl);
  const meta = metaValues(html);
  const product = nodesOfType(jsonLd(html), (t) => t === "Product" || t === "ProductGroup")[0] ?? {};
  const titleJson = cleanText(product.name, 500), titleOg = cleanText(meta.get("og:title"), 500);
  const titleDoc = cleanText((html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/iu) ?? [])[1], 500);
  const descJson = cleanText(product.description, 900), descOg = cleanText(meta.get("og:description"), 900), descMeta = cleanText(meta.get("description"), 900);
  const raw = Array.isArray(product.image) ? product.image : product.image ? [product.image] : [];
  const jsonImages = imageUrls(raw, page.toString());
  const og = imageUrls([meta.get("og:image")], page.toString())[0] ?? null;
  const fallback = jsonImages.length || og ? [] : htmlImages(html, page.toString(), titleJson ?? titleOg ?? titleDoc);
  const images = jsonImages.length ? jsonImages : og ? [og] : fallback;
  const rawOffers = Array.isArray(product.offers) ? product.offers : product.offers ? [product.offers] : [];
  const offers: ProductPageEvidence["offers"] = rawOffers.flatMap((v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return [];
    const o = v as Record<string, unknown>;
    const price = amount(o.price ?? o.lowPrice);
    const currency = typeof o.priceCurrency === "string" && /^[A-Z]{3}$/u.test(o.priceCurrency) ? o.priceCurrency : null;
    const availability = typeof o.availability === "string" ? o.availability.split("/").at(-1)?.slice(0, 40) ?? null : null;
    return price || currency || availability ? [{ price, currency, availability }] : [];
  }).slice(0, 10);
  if (!offers.length && descMeta) {
    const found = new Set([...descMeta.matchAll(/(?<![\d.,])(\d{1,5}(?:[.,]\d{2}))\s*(?:€|EUR\b)/giu)].map((m) => m[1].replace(",", ".")));
    if (found.size === 1) offers.push({ price: [...found][0], currency: "EUR", availability: null, source: "meta-description" });
  }
  return {
    sourceUrl: page.toString(), evidenceStatus: "extracted-unverified",
    title: titleJson ?? titleOg ?? titleDoc, titleSource: titleJson ? "json-ld" : titleOg ? "open-graph" : titleDoc ? "document-title" : null,
    description: descJson ?? descOg ?? descMeta, descriptionSource: descJson ? "json-ld" : descOg ? "open-graph" : descMeta ? "meta-description" : null,
    images, imageSource: jsonImages.length ? "json-ld" : og ? "open-graph" : fallback.length ? "html-image" : null, offers,
  };
}

// ------------------------------------------------------------------ brand site profile

export type BrandSiteProfile = {
  sourceUrl: string; evidenceStatus: "extracted-unverified"; name: string | null; description: string | null; language: string | null;
  themeColor: string | null; logoCandidates: string[]; contacts: { phones: string[]; emails: string[]; address: string | null };
  navigation: Array<{ label: string; url: string }>; socialLinks: string[]; keywords: string[];
};
const SOCIAL = /^(?:www\.)?(?:instagram\.com|facebook\.com|tiktok\.com|youtube\.com|linkedin\.com|x\.com|twitter\.com|pinterest\.com)$/iu;
const SERVICE = /(?:privacy|privat|cookie|terms|noteikum|lietosan|politik|login|cart|grozs|checkout|favor|wishlist|compar|salidz|favoriti|pasutijum)/iu;
const httpsUrl = (value: string | undefined, base: URL) => { try { const u = new URL(value ?? "", base); return u.protocol === "https:" ? u.toString() : null; } catch { return null; } };

export function parseBrandSiteProfile(html: string, sourceUrl: string): BrandSiteProfile {
  const base = new URL(sourceUrl);
  const metas = metaValues(html);
  const org = nodesOfType(jsonLd(html), (t) => /^(Organization|LocalBusiness|Store|Corporation|OnlineStore|HomeAndConstructionBusiness)$/u.test(t))[0] ?? null;
  const logo: string[] = [];
  const pushLogo = (v: unknown) => { const u = httpsUrl(typeof v === "string" ? v : (v as { url?: string } | null)?.url, base); if (u && !logo.includes(u)) logo.push(u); };
  if (org) pushLogo(org.logo);
  for (const m of html.matchAll(/<link\b[^>]*>/giu)) { const a = attributes(m[0]); if (/icon/iu.test(a.get("rel") ?? "") && !/\.svg$/iu.test(a.get("href") ?? "")) pushLogo(a.get("href")); }
  pushLogo(metas.get("og:image"));
  const navigation: BrandSiteProfile["navigation"] = [], socialLinks: string[] = [], phones = new Set<string>(), emails = new Set<string>();
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/giu)) {
    const href = attributes(`<a ${m[1]}>`).get("href") ?? "";
    if (/^tel:/iu.test(href)) { phones.add(href.replace(/^tel:/iu, "").replace(/\s+/gu, "")); continue; }
    if (/^mailto:/iu.test(href)) { emails.add(href.replace(/^mailto:/iu, "").split("?")[0]); continue; }
    const url = httpsUrl(href.split("#")[0], base);
    if (!url) continue;
    const p = new URL(url);
    if (SOCIAL.test(p.hostname)) { if (!socialLinks.includes(url)) socialLinks.push(url); continue; }
    const label = cleanText(m[2], 80);
    if (!label || p.hostname !== base.hostname || SERVICE.test(url) || navigation.some((n) => n.url === url) || navigation.length >= 60) continue;
    navigation.push({ label, url });
  }
  const addr = org && typeof org.address === "object" && org.address ? cleanText(Object.values(org.address as Record<string, unknown>).filter((v) => typeof v === "string" && !v.startsWith("http") && v !== "PostalAddress").join(", ")) : null;
  const keywords = (metas.get("keywords") ?? "").split(",").map((k) => k.trim()).filter((k) => k.length >= 3 && k.length <= 40).slice(0, 12);
  return {
    sourceUrl: base.toString(), evidenceStatus: "extracted-unverified",
    name: cleanText(org?.name ?? metas.get("og:site_name") ?? html.match(/<title>([\s\S]*?)<\/title>/iu)?.[1], 120),
    description: cleanText(org?.description ?? metas.get("og:description") ?? metas.get("description"), 500),
    language: cleanText(html.match(/<html\b[^>]*\blang=["']([\w-]+)["']/iu)?.[1], 12),
    themeColor: /^#[\da-f]{6}$/iu.test(metas.get("theme-color") ?? "") ? metas.get("theme-color")!.toUpperCase() : null,
    logoCandidates: logo.slice(0, 5), contacts: { phones: [...phones].slice(0, 5), emails: [...emails].slice(0, 5), address: addr },
    navigation, socialLinks: socialLinks.slice(0, 8), keywords,
  };
}

// ------------------------------------------------------------------ links in a request

/** http(s) links of a free text, de-duplicated, trailing punctuation removed. */
export function extractUrls(text: string, limit = 6): string[] {
  const found = (text.match(/https?:\/\/[^\s<>"'“”«»]+/giu) ?? []).map((u) => u.replace(/[),.;!?]+$/u, ""));
  const out: string[] = [];
  for (const u of found) { try { const n = new URL(u); n.hash = ""; if (!out.includes(n.toString())) out.push(n.toString()); } catch { /* not a url */ } }
  return out.slice(0, limit);
}
