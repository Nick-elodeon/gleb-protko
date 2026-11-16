/**
 * SEO-краулер клиента (перенос `seo-audit-crawl.ts` Social Assist). Без JS, один хост (HTTPS), robots.txt и лимиты:
 * до 50 страниц, до 5 sitemap, 45 секунд на весь обход. ВСЕ запросы — только через `safeFetch` (SSRF: внутренние адреса,
 * подмена DNS, редиректы, размер, время). Текст страниц — недоверенный: в модель не уходит, только в находки.
 */
import { safeFetch, SafeFetchError, SAFE_FETCH_USER_AGENT, type SafeFetchOptions } from "../safe-fetch";
import type { SeoAuditResult, SeoFinding, SeoPage } from "../content-core/seo-types";
import { parseHtml, wordCount, type Parsed } from "./html";
import { robotsAllows, sitemapsOf } from "./robots";

export const SEO_LIMITS = { maxPages: 50, maxSitemaps: 5, maxUrlLength: 2_000, maxLinksPerPage: 50, maxHreflangPerPage: 20, maxAuditMs: 45_000, maxPageBytes: 1_500_000 } as const;
const TRACKING = /^(?:utm_.+|fbclid|gclid|msclkid|_ga)$/iu;
const SENSITIVE_QUERY = /(?:access[_-]?token|api[_-]?key|auth|code|credential|email|key|password|secret|session|signature|token)/iu;

export class SeoAuditError extends Error {
  constructor(readonly code: "invalid_url" | "invalid_limit" | "blocked", message: string) { super(message); this.name = "SeoAuditError"; }
}

/** What a fetch returns to the crawler. */
export type CrawlDoc = { status: number; finalUrl: string; contentType: string; body: string; redirectCount: number; xRobotsTag: string | null };
export type CrawlDeps = { fetchDocument: (url: string, signal?: AbortSignal) => Promise<CrawlDoc> };

/** Production fetch: `safeFetch` with our user agent. Errors stay `SafeFetchError`. */
export const safeCrawlDeps = (over: Partial<SafeFetchOptions> = {}): CrawlDeps => ({
  async fetchDocument(url, signal) {
    const r = await safeFetch(url, { signal, userAgent: SAFE_FETCH_USER_AGENT, maxBytes: SEO_LIMITS.maxPageBytes, timeoutMs: 10_000, maxRedirects: 4, headers: { accept: "text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.5" }, ...over });
    return { status: r.status, finalUrl: r.finalUrl, contentType: r.contentType.split(";", 1)[0].trim().toLowerCase(), body: r.text(), redirectCount: r.redirects.length, xRobotsTag: r.headers["x-robots-tag"] ?? null };
  },
});

function normalizeUrl(value: string, base: string, origin: string): string | null {
  try {
    const url = new URL(value, base);
    if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password || url.href.length > SEO_LIMITS.maxUrlLength) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key) || SENSITIVE_QUERY.test(key)) url.searchParams.delete(key);
    return url.href;
  } catch { return null; }
}

/** «shop.lv» → «https://shop.lv/». Только HTTPS, без порта и логина; чужие/внутренние адреса отсекает `safeFetch` при обходе. */
export function normalizeSeoAuditUrl(siteUrl: string): string {
  let start: URL;
  try {
    const t = siteUrl.trim();
    start = new URL(/^https?:\/\//iu.test(t) ? t : `https://${t}`);
  } catch { throw new SeoAuditError("invalid_url", "Адрес сайта записан с ошибкой."); }
  if (start.protocol !== "https:") throw new SeoAuditError("invalid_url", "Проверяем только сайты с https://. Укажите адрес вида https://example.lv.");
  if (!start.hostname || start.username || start.password || (start.port && start.port !== "443")) throw new SeoAuditError("invalid_url", "Адрес сайта записан с ошибкой: уберите логин и порт.");
  start.hash = "";
  for (const key of [...start.searchParams.keys()]) if (TRACKING.test(key) || SENSITIVE_QUERY.test(key)) start.searchParams.delete(key);
  if (start.href.length > SEO_LIMITS.maxUrlLength) throw new SeoAuditError("invalid_url", "Адрес слишком длинный.");
  return start.href;
}

const finding = (code: string, severity: SeoFinding["severity"], url: string, evidence: string, recommendation: string, params?: SeoFinding["params"]): SeoFinding =>
  ({ code, severity, url, evidence: evidence.slice(0, 300), recommendation, ...(params ? { params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === "string" ? v.slice(0, 300) : v])) } : {}) });

const rel = (e: { attrs: Record<string, string> }) => (e.attrs.rel ?? "").toLowerCase().split(/\s+/u);

function pageFacts(doc: CrawlDoc, parsed: Parsed) {
  const { els } = parsed;
  const meta = els.filter((e) => e.tag === "meta");
  const descriptions = meta.filter((e) => (e.attrs.name ?? "").toLowerCase() === "description").map((e) => (e.attrs.content ?? "").trim()).filter(Boolean);
  const robots = meta.filter((e) => ["robots", "googlebot"].includes((e.attrs.name ?? "").toLowerCase())).map((e) => e.attrs.content ?? "").join(",");
  const canonicalNodes = els.filter((e) => e.tag === "link" && rel(e).includes("canonical"));
  const hreflangAll = els.filter((e) => e.tag === "link" && rel(e).includes("alternate") && e.attrs.hreflang)
    .flatMap((e) => (e.attrs.href && e.attrs.href.length <= SEO_LIMITS.maxUrlLength ? [{ language: e.attrs.hreflang.slice(0, 35), href: e.attrs.href }] : []));
  const ld = parsed.scripts.filter((s) => s.type === "application/ld+json");
  const schema = new Set<string>();
  let invalid = 0;
  for (const s of ld.slice(0, 20)) { try { collectTypes(JSON.parse(s.text), schema); } catch { invalid++; } }
  const origin = new URL(doc.finalUrl).origin;
  const links = [...new Set(els.filter((e) => e.tag === "a" || e.tag === "area").flatMap((e) => { const n = e.attrs.href ? normalizeUrl(e.attrs.href, doc.finalUrl, origin) : null; return n ? [n] : []; }))];
  const og = (name: string) => meta.some((e) => (e.attrs.property ?? "").toLowerCase() === name && (e.attrs.content ?? "").trim());
  const insecure = (v?: string) => Boolean(v && /^http:\/\//iu.test(v.trim()));
  const mixed = els.filter((e) => (["img", "script", "iframe", "source", "audio", "video"].includes(e.tag) && insecure(e.attrs.src)) || (e.tag === "link" && rel(e).includes("stylesheet") && insecure(e.attrs.href))).length;
  const headerNoindex = /(?:^|[,\s])noindex(?:$|[,\s])/iu.test(doc.xRobotsTag ?? "");
  return {
    title: parsed.title || null, description: descriptions[0]?.slice(0, 1_000) ?? null, descriptionCount: descriptions.length,
    canonical: canonicalNodes.length === 1 ? canonicalNodes[0].attrs.href?.slice(0, SEO_LIMITS.maxUrlLength) ?? null : null, canonicalCount: canonicalNodes.length,
    noindex: /(?:^|[,\s])noindex(?:$|[,\s])/iu.test(robots) || headerNoindex,
    h1Count: els.filter((e) => e.tag === "h1").length, internalLinks: links.slice(0, SEO_LIMITS.maxLinksPerPage), internalLinkCount: links.length, internalLinksTruncated: links.length > SEO_LIMITS.maxLinksPerPage,
    missingAltImages: els.filter((e) => e.tag === "img" && !("alt" in e.attrs)).length, hreflang: hreflangAll.slice(0, SEO_LIMITS.maxHreflangPerPage), hreflangCount: hreflangAll.length,
    jsonLdBlocks: ld.length, invalidJsonLdBlocks: invalid, wordCount: wordCount(parsed.bodyText), h2Count: els.filter((e) => e.tag === "h2").length,
    hasViewport: meta.some((e) => (e.attrs.name ?? "").toLowerCase() === "viewport" && Boolean(e.attrs.content)), htmlLang: parsed.htmlLang,
    ogComplete: og("og:title") && og("og:description") && og("og:image"), mixedContent: mixed, imageCount: els.filter((e) => e.tag === "img").length, schemaTypes: [...schema].slice(0, 20), bytes: doc.body.length,
  };
}
type Facts = ReturnType<typeof pageFacts>;

function collectTypes(value: unknown, into: Set<string>, depth = 0) {
  if (depth > 6 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) { for (const v of value.slice(0, 50)) collectTypes(v, into, depth + 1); return; }
  const r = value as Record<string, unknown>;
  for (const t of Array.isArray(r["@type"]) ? r["@type"] : [r["@type"]]) if (typeof t === "string") into.add(t.slice(0, 60));
  if (r["@graph"]) collectTypes(r["@graph"], into, depth + 1);
}

function parseSitemap(xml: string) {
  const root = /<\s*(urlset|sitemapindex)\b/i.exec(xml)?.[1]?.toLowerCase() ?? "";
  const locs = [...xml.matchAll(/<\s*(?:[\w-]+:)?loc\s*>\s*([^<]+?)\s*<\s*\/\s*(?:[\w-]+:)?loc\s*>/gi)].map((m) => m[1].replace(/&amp;/g, "&"));
  const unique = [...new Set(locs)];
  return { rootName: root, locations: unique.slice(0, 500), truncated: unique.length > 500 };
}

function pageFindings(page: SeoPage, facts: Partial<Facts>, all: SeoPage[]): SeoFinding[] {
  const out: SeoFinding[] = [];
  if (page.status >= 400) out.push(finding("page-http-error", "critical", page.url, `HTTP ${page.status}`, "Исправьте ошибку сервера или уберите URL из внутренних ссылок и sitemap.", { status: page.status }));
  else if (page.status !== 200) out.push(finding("page-non-200", "warning", page.url, `HTTP ${page.status}`, "Проверьте, должен ли URL отдавать код 200.", { status: page.status }));
  if (page.redirectCount) out.push(finding("redirected-url", "info", page.url, `Переходов: ${page.redirectCount}; итоговый URL: ${page.finalUrl}`, "В sitemap и внутренних ссылках указывайте конечный URL напрямую.", { count: page.redirectCount, finalUrl: page.finalUrl }));
  if (page.status !== 200) return out;
  const origin = new URL(page.finalUrl).origin;
  if (!page.title) out.push(finding("title-missing", "critical", page.url, "Тег <title> отсутствует или пуст.", "Добавьте уникальный заголовок страницы, кратко описывающий её содержание."));
  else if (page.title.length > 60) out.push(finding("title-long", "warning", page.url, `${page.title.length} символов`, "Сократите заголовок без потери смысла; длина — ориентир, не жёсткое правило поисковика.", { length: page.title.length }));
  if (!page.description) out.push(finding("description-missing", "warning", page.url, "Meta description отсутствует или пуст.", "Добавьте точное краткое описание страницы; поисковик может выбрать другой сниппет."));
  else if ((facts.descriptionCount ?? 0) > 1) out.push(finding("description-duplicate-tag", "warning", page.url, `Найдено тегов description: ${facts.descriptionCount}`, "Оставьте один осмысленный meta description.", { count: facts.descriptionCount ?? 0 }));
  if ((facts.canonicalCount ?? 0) > 1) out.push(finding("canonical-multiple", "critical", page.url, `Найдено canonical: ${facts.canonicalCount}`, "Оставьте один однозначный canonical.", { count: facts.canonicalCount ?? 0 }));
  else if (!page.canonical) out.push(finding("canonical-missing", "info", page.url, "Canonical не найден.", "Проверьте, нужна ли странице явная самоканоникализация."));
  else {
    const resolved = normalizeUrl(page.canonical, page.finalUrl, origin);
    if (!resolved) out.push(finding("canonical-out-of-scope", "warning", page.url, "Canonical указывает за пределы проверяемого HTTPS-origin.", "Проверьте целевой домен и язык вручную; внешний canonical не сверяется этим аудитом."));
    else if (resolved !== page.finalUrl) out.push(finding("canonical-differs", "warning", page.url, `Canonical: ${resolved}`, "Убедитесь, что это намеренная каноническая версия, а не случайное объединение страниц.", { canonical: resolved }));
  }
  if (page.noindex) out.push(finding("noindex", "critical", page.url, "Обнаружен директивный noindex.", "Проверьте, должна ли страница исключаться из индекса; факт найден в HTML/заголовке, индекс поисковика здесь не проверяется."));
  if (page.h1Count !== 1) out.push(finding("h1-count", "warning", page.url, `Найдено H1: ${page.h1Count}`, "Проверьте, что у страницы есть один основной видимый заголовок; это рекомендация структуры, не гарантия ранжирования.", { count: page.h1Count }));
  if (page.missingAltImages) out.push(finding("image-alt-missing", "warning", page.url, `Изображений без атрибута alt: ${page.missingAltImages}`, "Добавьте осмысленный alt содержательным изображениям; декоративным задайте пустой alt.", { count: page.missingAltImages }));
  if (page.internalLinksTruncated) out.push(finding("internal-links-sampled", "info", page.url, `Найдено внутренних ссылок: ${page.internalLinkCount}; для обхода проверена выборка до ${SEO_LIMITS.maxLinksPerPage}.`, "Отчёт о ссылках этой страницы ограничен, поэтому дополнительные битые ссылки могут не попасть в результаты.", { count: page.internalLinkCount, limit: SEO_LIMITS.maxLinksPerPage }));
  if (page.hreflangCount > SEO_LIMITS.maxHreflangPerPage) out.push(finding("hreflang-sampled", "info", page.url, `Найдено hreflang-ссылок: ${page.hreflangCount}; проверена выборка до ${SEO_LIMITS.maxHreflangPerPage}.`, "Отчёт по языковым альтернативам ограничен и может не включать все варианты.", { count: page.hreflangCount, limit: SEO_LIMITS.maxHreflangPerPage }));
  if (page.invalidJsonLdBlocks) out.push(finding("json-ld-invalid", "warning", page.url, `Некорректных JSON-LD блоков: ${page.invalidJsonLdBlocks}`, "Исправьте синтаксис и затем отдельно проверьте соответствие типа schema видимому содержанию.", { count: page.invalidJsonLdBlocks }));
  if (page.title && page.title.length < 15) out.push(finding("title-short", "info", page.url, `${page.title.length} символов`, "Сделайте заголовок информативнее: что это и для кого.", { length: page.title.length }));
  if (page.description && page.description.length > 170) out.push(finding("description-long", "info", page.url, `${page.description.length} символов`, "Сократите описание, иначе Google обрежет его.", { length: page.description.length }));
  if (page.description && page.description.length < 50) out.push(finding("description-short", "info", page.url, `${page.description.length} символов`, "Опишите страницу подробнее: польза и призыв к действию.", { length: page.description.length }));
  if (page.hasViewport === false) out.push(finding("viewport-missing", "warning", page.url, "Нет meta viewport.", 'Добавьте <meta name="viewport" content="width=device-width, initial-scale=1">, иначе страница плохо выглядит на телефоне.'));
  if (page.htmlLang === null) out.push(finding("lang-missing", "warning", page.url, "У <html> нет атрибута lang.", 'Укажите язык страницы, например lang="lv".'));
  if (page.ogComplete === false) out.push(finding("og-incomplete", "info", page.url, "Не хватает og:title, og:description или og:image.", "Добавьте Open Graph, чтобы ссылка красиво выглядела в соцсетях и мессенджерах."));
  if (typeof page.wordCount === "number" && page.wordCount < 150) out.push(finding("thin-content", page.wordCount < 50 ? "warning" : "info", page.url, `Слов на странице: ${page.wordCount}`, "Добавьте полезный текст: для кого, что вы предлагаете, цены, ответы на вопросы.", { words: page.wordCount }));
  if (typeof page.wordCount === "number" && page.wordCount > 300 && page.h2Count === 0) out.push(finding("h2-missing", "info", page.url, "Длинный текст без подзаголовков H2.", "Разбейте текст подзаголовками: так проще читать и лучше понимает поиск."));
  if (page.mixedContent) out.push(finding("mixed-content", "warning", page.url, `Ресурсов по http: ${page.mixedContent}`, "Переведите картинки, скрипты и стили на https.", { count: page.mixedContent }));
  if (typeof page.ms === "number" && page.ms > 1500) out.push(finding("slow-response", page.ms > 3000 ? "critical" : "warning", page.url, `Ответ сервера: ${page.ms} мс`, "Ускорьте сервер: кэш, сжатие, более быстрый хостинг.", { ms: page.ms }));
  if (typeof page.bytes === "number" && page.bytes > 500_000) out.push(finding("heavy-html", "warning", page.url, `Размер HTML: ${Math.round(page.bytes / 1000)} КБ`, "Уберите лишнюю разметку и встроенные данные.", { kb: Math.round(page.bytes / 1000) }));
  const reciprocal = page.hreflang.some((h) => normalizeUrl(h.href, page.finalUrl, origin) === page.finalUrl);
  if (page.hreflang.length && !reciprocal) out.push(finding("hreflang-self-missing", "warning", page.url, "В hreflang-наборе нет ссылки на саму страницу.", "Добавьте самоссылку и проверьте двусторонние ссылки и доступность каждой локали."));
  const incoming = all.filter((c) => c.internalLinks.includes(page.url) || c.internalLinks.includes(page.finalUrl)).length;
  if (incoming === 0 && page.url !== all[0]?.url) out.push(finding("orphan-candidate", "info", page.url, "На URL не найдено входящих ссылок среди проверенных страниц.", "Проверьте внутренние ссылки. Это кандидат на orphan, вывод ограничен фактическим покрытием обхода."));
  return out;
}

const BLOCKED = new Set(["blocked_scheme", "blocked_port", "blocked_host", "blocked_address", "invalid_url", "dns_failed"]);

/** Static HTML audit of one HTTPS host. `onProgress` gets the number of crawled pages (for the progress bar). */
export async function crawlSite(siteUrl: string, options: { maxPages?: number; maxDurationMs?: number; deps?: CrawlDeps; onProgress?: (crawled: number) => void | Promise<void>; isCancelled?: () => Promise<boolean> } = {}): Promise<SeoAuditResult> {
  const start = new URL(normalizeSeoAuditUrl(siteUrl));
  const origin = start.origin;
  const maxPages = options.maxPages ?? SEO_LIMITS.maxPages;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > SEO_LIMITS.maxPages) throw new SeoAuditError("invalid_limit", "Лимит страниц от 1 до 50.");
  const maxDurationMs = options.maxDurationMs ?? SEO_LIMITS.maxAuditMs;
  if (!Number.isInteger(maxDurationMs) || maxDurationMs < 1 || maxDurationMs > SEO_LIMITS.maxAuditMs) throw new SeoAuditError("invalid_limit", "Время обхода не больше 45 секунд.");
  const deps = options.deps ?? safeCrawlDeps();
  const deadline = Date.now() + maxDurationMs;
  const fetchDoc = (url: string) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error("SEO_AUDIT_TIME_LIMIT");
    return deps.fetchDocument(url, AbortSignal.timeout(left));
  };
  const findings: SeoFinding[] = [];
  const pages: SeoPage[] = [];
  const details = new Map<string, Partial<Facts>>();
  let robots = "";
  const robotsUrl = new URL("/robots.txt", origin).href;
  const empty = (reason: string): SeoAuditResult => ({ startUrl: start.href, pages, findings, coverage: { requested: 0, crawled: 0, limit: maxPages, complete: false, reason, findingsTruncated: false } });
  try {
    const r = await fetchDoc(robotsUrl);
    if (new URL(r.finalUrl).origin !== origin) throw new Error("off-site robots");
    if (r.status === 200 && (!r.contentType || ["text/plain", "application/octet-stream"].includes(r.contentType))) robots = r.body;
    else if (r.status === 404 || r.status === 410) findings.push(finding("robots-not-found", "info", robotsUrl, `HTTP ${r.status}`, "Если robots.txt не нужен, это допустимо; иначе добавьте правила обхода и ссылку на sitemap.", { status: r.status }));
    else {
      findings.push(finding("robots-unavailable", "warning", robotsUrl, `HTTP ${r.status}`, "Проверьте доступность robots.txt. Обход остановлен, чтобы не игнорировать неизвестные правила.", { status: r.status }));
      return empty("robots-unavailable");
    }
  } catch (e) {
    // внутренний или служебный адрес — это не «сайт не отвечает», а отказ: показываем понятную причину и ничего не обходим
    if (e instanceof SafeFetchError && BLOCKED.has(e.code)) throw new SeoAuditError("blocked", e.userText);
    findings.push(finding("robots-unavailable", "warning", robotsUrl, "Не удалось получить robots.txt.", "Проверьте доступность robots.txt. Обход остановлен, чтобы не игнорировать неизвестные правила.", { failed: 1 }));
    return empty("robots-unavailable");
  }
  const allows = (u: string) => { const x = new URL(u); return robotsAllows(robots, x.pathname + x.search); };

  const sitemapUrls = sitemapsOf(robots).flatMap((v) => { const n = normalizeUrl(v, robotsUrl, origin); return n ? [n] : []; });
  if (!sitemapUrls.length) sitemapUrls.push(new URL("/sitemap.xml", origin).href);
  const seeds: string[] = [start.href];
  let sitemapFound = false, reason: string | null = null, discoveryTruncated = false;
  const sq = [...new Set(sitemapUrls)].slice(0, SEO_LIMITS.maxSitemaps);
  const sv = new Set<string>();
  while (sq.length && sv.size < SEO_LIMITS.maxSitemaps) {
    const su = sq.shift()!;
    if (sv.has(su)) continue;
    sv.add(su);
    if (!allows(su)) continue;
    try {
      if (Date.now() >= deadline) { reason = "time-limit"; break; }
      const d = await fetchDoc(su);
      if (d.status !== 200 || !/xml|text\/plain/iu.test(d.contentType)) continue;
      const sm = parseSitemap(d.body);
      sitemapFound = true;
      discoveryTruncated ||= sm.truncated;
      for (const loc of sm.locations) {
        const n = normalizeUrl(loc, d.finalUrl, origin);
        if (!n) continue;
        if (sm.rootName === "sitemapindex") {
          if (!sv.has(n) && sq.length + sv.size < SEO_LIMITS.maxSitemaps) sq.push(n); else if (!sv.has(n)) discoveryTruncated = true;
        } else if (!seeds.includes(n) && seeds.length < SEO_LIMITS.maxPages) seeds.push(n);
        else if (!seeds.includes(n)) discoveryTruncated = true;
      }
    } catch {
      if (Date.now() >= deadline) { reason = "time-limit"; break; }
      findings.push(finding("sitemap-unavailable", "info", su, "Sitemap не удалось прочитать.", "Проверьте URL и доступность sitemap; обход внутренних ссылок продолжится."));
    }
  }
  const queue = seeds.map((url) => ({ url, depth: url === start.href ? 0 : (null as number | null) }));
  const queued = new Set(queue.map((q) => q.url));
  const visited = new Set<string>();
  if (Date.now() >= deadline) reason = "time-limit";
  while (!reason && queue.length && pages.length < maxPages) {
    if (Date.now() >= deadline) { reason = "time-limit"; break; }
    if (await options.isCancelled?.()) { reason = "cancelled"; break; }
    const cur = queue.shift()!;
    if (visited.has(cur.url)) continue;
    visited.add(cur.url);
    if (!allows(cur.url)) { findings.push(finding("robots-blocked-page", "info", cur.url, "URL запрещён robots.txt; страница не запрашивалась.", "Если URL должен проверяться, скорректируйте robots.txt по правилам вашего сайта.")); continue; }
    const t0 = Date.now();
    let doc: CrawlDoc;
    try { doc = await fetchDoc(cur.url); }
    catch (e) {
      if (Date.now() >= deadline) { reason = "time-limit"; break; }
      if (e instanceof SafeFetchError && BLOCKED.has(e.code)) { findings.push(finding("page-unavailable", "warning", cur.url, e.userText, "Адрес закрыт для проверки (внутренняя сеть или служебный адрес).")); continue; }
      findings.push(finding("page-unavailable", "warning", cur.url, "Не удалось получить документ.", "Проверьте DNS, TLS, доступность и ограничения сервера.")); continue;
    }
    // редирект на другой сайт: чужой сайт не обходим
    if (new URL(doc.finalUrl).origin !== origin) { findings.push(finding("redirected-off-site", "warning", cur.url, `Ведёт на другой сайт: ${new URL(doc.finalUrl).origin}`, "Внутренняя ссылка уводит с проверяемого сайта; проверьте её.", { to: new URL(doc.finalUrl).origin })); continue; }
    if (doc.status !== 200 || (doc.contentType && !["text/html", "application/xhtml+xml"].includes(doc.contentType))) {
      pages.push({ url: cur.url, finalUrl: doc.finalUrl, status: doc.status, redirectCount: doc.redirectCount, title: null, description: null, canonical: null, noindex: false, h1Count: 0, internalLinks: [], internalLinkCount: 0, internalLinksTruncated: false, missingAltImages: 0, hreflang: [], hreflangCount: 0, jsonLdBlocks: 0, invalidJsonLdBlocks: 0, depth: cur.depth });
      await options.onProgress?.(pages.length);
      continue;
    }
    const facts = pageFacts(doc, parseHtml(doc.body));
    details.set(cur.url, facts);
    const { descriptionCount: _d, canonicalCount: _c, ...pageFields } = facts;
    void _d; void _c;
    pages.push({ url: cur.url, finalUrl: doc.finalUrl, status: doc.status, redirectCount: doc.redirectCount, ...pageFields, depth: cur.depth, ms: Date.now() - t0 });
    await options.onProgress?.(pages.length);
    const links = [...facts.internalLinks, ...facts.hreflang.flatMap((h) => { const n = normalizeUrl(h.href, doc.finalUrl, origin); return n ? [n] : []; })];
    for (const link of links) {
      if (!queued.has(link) && !visited.has(link) && queue.length + pages.length < SEO_LIMITS.maxPages * 3) { queue.push({ url: link, depth: cur.depth === null ? null : cur.depth + 1 }); queued.add(link); }
      else if (!queued.has(link) && !visited.has(link)) discoveryTruncated = true;
    }
    if (queue.length + pages.length >= SEO_LIMITS.maxPages * 3 && pages.length < maxPages) reason = "link-frontier-capped";
  }
  if (queue.length && pages.length >= maxPages) reason = "page-limit";

  const duplicates = (field: "title" | "description") => {
    const by = new Map<string, string[]>();
    for (const p of pages) { const v = p[field]?.trim().toLocaleLowerCase(); if (v) by.set(v, [...(by.get(v) ?? []), p.url]); }
    for (const [v, urls] of by) if (urls.length > 1) findings.push(finding(`duplicate-${field}`, "warning", urls[0], `${urls.length} страниц: ${urls.join(", ")}; значение «${v}».`, "Сделайте метаданные уникальными только там, где страницы действительно различаются.", { count: urls.length, urls: urls.join(", "), value: v }));
  };
  const byUrl = new Map(pages.flatMap((p) => [[p.url, p] as const, [p.finalUrl, p] as const]));
  for (const page of pages) {
    findings.push(...pageFindings(page, details.get(page.url) ?? {}, pages));
    for (const alt of page.hreflang) {
      const target = normalizeUrl(alt.href, page.finalUrl, origin);
      if (!/^(?:x-default|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/iu.test(alt.language)) findings.push(finding("hreflang-language-invalid", "warning", page.url, `Неподдерживаемый формат языка: ${alt.language}`, "Укажите корректный язык ISO 639-1/639-2 с необязательным регионом.", { language: alt.language }));
      if (!target) { findings.push(finding("hreflang-out-of-scope", "info", page.url, "Альтернативный URL не принадлежит текущему HTTPS-origin и не проверялся.", "Проверьте внешний языковой вариант отдельно и убедитесь в взаимных ссылках.")); continue; }
      const dest = byUrl.get(target);
      if (dest && !dest.hreflang.some((b) => normalizeUrl(b.href, dest.finalUrl, origin) === page.finalUrl)) findings.push(finding("hreflang-not-reciprocal", "warning", page.url, `Нет обратной ссылки с ${target}.`, "Добавьте reciprocal hreflang-ссылку и проверьте все языковые URL.", { target }));
      else if (!dest && visited.has(target)) findings.push(finding("hreflang-target-unavailable", "warning", page.url, `Языковой URL не дал доступной HTML-страницы: ${target}`, "Проверьте ответ и индексируемость языковой версии.", { target }));
    }
    for (const link of page.internalLinks) {
      const t = byUrl.get(link);
      if (t && t.status >= 400) findings.push(finding("internal-link-http-error", "warning", page.url, `Внутренняя ссылка ${link} отвечает HTTP ${t.status}.`, "Исправьте ссылку или восстановите целевую страницу.", { link, status: t.status }));
    }
  }
  duplicates("title"); duplicates("description");
  const cg = new Map<string, string[]>();
  for (const p of pages) { if (!p.canonical) continue; const c = normalizeUrl(p.canonical, p.finalUrl, origin); if (c) cg.set(c, [...(cg.get(c) ?? []), p.url]); }
  for (const [c, urls] of cg) if (urls.length > 1) findings.push(finding("duplicate-canonical", "warning", urls[0], `${urls.length} страниц указывают на ${c}.`, "Проверьте, намеренно ли страницы объединены одним canonical.", { count: urls.length, canonical: c }));
  if (!sitemapFound && !reason) findings.push(finding("sitemap-missing", "warning", origin, "Файл sitemap не найден.", "Создайте sitemap.xml и укажите его в robots.txt, чтобы Google быстрее находил страницы."));
  const aiBots = ["GPTBot", "ClaudeBot", "anthropic-ai", "Google-Extended", "CCBot", "PerplexityBot"].filter((b) => new RegExp(`user-agent:\\s*${b}\\s*(?:\\r?\\n\\s*(?:#.*)?)*disallow:\\s*/\\s*(?:$|\\r?\\n)`, "imu").test(robots));
  if (aiBots.length) findings.push(finding("ai-bots-blocked", "info", robotsUrl, `Закрыты для ИИ-ботов: ${aiBots.join(", ")}`, "Если вы хотите попадать в ответы ИИ-поиска, откройте этих ботов; если закрыто намеренно, оставьте как есть.", { bots: aiBots.join(", ") }));
  const home = pages[0];
  if (home && home.status === 200 && pages.every((p) => !(p.schemaTypes ?? []).length)) findings.push(finding("schema-missing", "warning", home.url, "Структурированные данные не найдены ни на одной странице.", "Добавьте разметку Organization или LocalBusiness, а для товаров Product."));
  else if (home && home.status === 200 && !pages.some((p) => (p.schemaTypes ?? []).some((t) => /^(Organization|LocalBusiness|Store|Corporation|WebSite)$/u.test(t)))) findings.push(finding("schema-organization-missing", "info", home.url, "Нет разметки Organization/LocalBusiness.", "Добавьте данные о компании: название, адрес, телефон, логотип."));
  if (!reason && Date.now() < deadline - 3_000) {
    try { const l = await fetchDoc(new URL("/llms.txt", origin).href); if (l.status !== 200) findings.push(finding("llms-txt-missing", "info", origin, `HTTP ${l.status}`, "Файл llms.txt помогает ИИ-поиску понять сайт; это необязательно, но полезно.", { status: l.status })); } catch { /* необязательная проба */ }
    const probe = `/gp-404-probe-${Math.random().toString(36).slice(2, 8)}`;
    if (robotsAllows(robots, probe)) {
      try { const p = await fetchDoc(new URL(probe, origin).href); if (p.status === 200 && new URL(p.finalUrl).pathname === probe) findings.push(finding("soft-404", "warning", origin, "Несуществующий адрес отвечает кодом 200.", "Настройте код 404 для несуществующих страниц, иначе поисковик индексирует пустые адреса.")); } catch { /* необязательная проба */ }
    }
  }
  const findingsTruncated = findings.length > 500;
  if (!reason && discoveryTruncated) reason = "discovery-limit";
  return { startUrl: start.href, pages, findings: findings.slice(0, 500), coverage: { requested: visited.size, crawled: pages.length, limit: maxPages, complete: !reason && queue.length === 0, reason, findingsTruncated } };
}
