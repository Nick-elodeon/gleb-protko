/** Пакет F без базы: формулы рекламы, импорт CSV, robots.txt, обход сайта (находки, SSRF), A/B-вердикт. Сеть запрещена: подмена DNS и транспорта. */
import { describe, it, expect } from "vitest";
import { buildReport, analyzeByRules, backtest, windowsAround, verdictOf, resultKindOf, type DailyRow } from "@/lib/ads/core";
import { parseAdsCsv, normalizeRow, parseNumber, parseDate } from "@/lib/ads/import";
import { robotsAllows, sitemapsOf } from "@/lib/seo/robots";
import { crawlSite, normalizeSeoAuditUrl, safeCrawlDeps, SeoAuditError, type CrawlDeps } from "@/lib/seo/crawl";
import { parseHtml } from "@/lib/seo/html";
import { contentAbVerdict, twoProportionZ, metricOf, abDefaults } from "@/lib/lab/content-ab-core";
import type { Resolver, Transport } from "@/lib/safe-fetch";

const row = (o: Partial<DailyRow>): DailyRow => ({ date: "2026-11-01", campaignId: "c1", campaignName: "C1", adId: "a1", adName: "A1", spendCents: 1000, impressions: 1000, clicks: 20, purchases: 0, purchaseValueCents: 0, leads: 0, ...o });
const day = (i: number) => new Date(Date.parse("2026-10-01T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);

describe("реклама: формулы", () => {
  it("CTR, CPC, цена результата, ROAS считает код из сумм", () => {
    const r = buildReport([row({ spendCents: 5000, impressions: 2000, clicks: 40, purchases: 5, purchaseValueCents: 25000 }), row({ date: "2026-11-02", spendCents: 5000, impressions: 2000, clicks: 60, purchases: 5, purchaseValueCents: 15000 })]);
    expect(r.overview.spend).toBe(100);
    expect(r.overview.ctr).toBeCloseTo(2.5, 5);
    expect(r.overview.cpc).toBeCloseTo(1, 5);
    expect(r.overview.cpa).toBe(10);
    expect(r.overview.roas).toBe(4);
    expect(r.kind).toBe("purchases");
  });
  it("без покупок результат — заявки, ROAS не считается", () => {
    const r = buildReport([row({ spendCents: 6000, leads: 3 }), row({ date: "2026-11-02", adId: "a2", spendCents: 6000, leads: 3 })]);
    expect(r.kind).toBe("leads");
    expect(r.overview.purchases).toBe(6);
    expect(r.overview.cpa).toBe(20);
    expect(r.overview.roas).toBeNull();
  });
  it("вердикт: мало расхода — «Мало данных», не «Не работает»", () => {
    const r = buildReport([row({ spendCents: 500, purchases: 0 })]);
    expect(verdictOf(r.overview, r.kind, true).verdict).toBe("early");
  });
  it("кампании без бренда выделены, а не угаданы по имени", () => {
    const r = buildReport([row({ business: null, campaignName: "Polar весна" })]);
    expect(r.unassigned.map((u) => u.campaignId)).toEqual(["c1"]);
  });
  it("анализ правилами: мало данных → без гипотез", () => {
    const small = analyzeByRules(buildReport([row({ spendCents: 1000 })]));
    expect(small.enoughData).toBe(false);
    expect(small.hypotheses).toEqual([]);
    expect(small.summary[0]).toMatch(/Мало данных/);
  });
  it("анализ правилами: усталая аудитория → гипотеза с окнами до/после", () => {
    const rows = Array.from({ length: 14 }, (_, i) => row({ date: day(i), spendCents: 1500, impressions: 3000, clicks: 50, leads: 1, frequency: 4.6 }));
    const a = analyzeByRules(buildReport(rows));
    expect(a.enoughData).toBe(true);
    const h = a.hypotheses[0];
    expect(h.title).toMatch(/Освежить креатив/);
    expect(h.windows.before.to < h.windows.after.from).toBe(true);
    expect(h.hypothesis).toMatch(/не доказана/);
  });
  it("до/после: лучше, хуже, мало данных", () => {
    const w = windowsAround("2026-10-15", 7);
    const mk = (from: string, spend: number, leads: number) => Array.from({ length: 7 }, (_, i) => row({ date: day(Number(from) + i), spendCents: spend * 100, leads }));
    const rows = [...mk("0", 10, 1), ...mk("7", 10, 2)];
    const better = backtest(rows, { from: day(0), to: day(6) }, { from: day(7), to: day(13) }, "leads");
    expect(better.verdict).toBe("better");
    const worse = backtest([...mk("0", 10, 2), ...mk("7", 10, 1)], { from: day(0), to: day(6) }, { from: day(7), to: day(13) }, "leads");
    expect(worse.verdict).toBe("worse");
    expect(backtest([], w.before, w.after, "leads").verdict).toBe("too_little_data");
    expect(resultKindOf([])).toBeTruthy();
  });
});

describe("импорт CSV", () => {
  const csv = [
    "Day,Campaign name,Ad name,Amount spent (EUR),Impressions,Link clicks,Leads",
    "2026-11-01,Весна,Видео 1,\"12,50\",3400,61,2",
    "2026-11-01,Весна,Видео 2,8.1,1200,20,0",
    ",,,Итого,,,",
    "2026-11-02,Весна,Видео 1,10,2000,30,1",
  ].join("\n");
  it("синонимы столбцов, запятая в числе, строка «Итого» пропущена", () => {
    const p = parseAdsCsv(csv);
    expect(p.rows).toHaveLength(3);
    expect(p.rows[0].spendCents).toBe(1250);
    expect(p.skipped).toBe(1);
    expect(p.currency).toBe("EUR");
  });
  it("нет обязательных столбцов → понятный список, не исключение", () => {
    const p = parseAdsCsv("a,b\n1,2");
    expect(p.rows).toEqual([]);
    expect(p.headers.missingRequired.length).toBeGreaterThan(0);
  });
  it("плохая дата и отрицательный расход — проблема строки, а не падение", () => {
    expect("problem" in normalizeRow({ date: "вчера", campaign: "x", ad: "y", spend: "1" })).toBe(true);
    expect("problem" in normalizeRow({ date: "2026-11-01", campaign: "x", ad: "y", spend: "-5" })).toBe(true);
    expect(parseNumber("1 234,5")).toBe(1234.5);
    expect(parseDate("01.11.2026")).toBe("2026-11-01");
  });
  it("файл больше 5 МБ отклоняется", () => {
    expect(() => parseAdsCsv("x".repeat(5 * 1024 * 1024 + 1))).toThrow(/5 МБ/);
  });
});

describe("robots.txt", () => {
  const txt = "User-agent: *\nDisallow: /admin\nAllow: /admin/public\nDisallow: /*.pdf$\nSitemap: https://x.lv/sitemap.xml\n\nUser-agent: GlebProtkoPanel\nDisallow: /private\n";
  it("своя группа важнее `*`, самое длинное правило выигрывает", () => {
    expect(robotsAllows(txt, "/admin")).toBe(true); // группа GlebProtkoPanel не закрывает /admin
    expect(robotsAllows(txt, "/private/x")).toBe(false);
    const star = "User-agent: *\nDisallow: /admin\nAllow: /admin/public\nDisallow: /*.pdf$";
    expect(robotsAllows(star, "/admin/secret")).toBe(false);
    expect(robotsAllows(star, "/admin/public/a")).toBe(true);
    expect(robotsAllows(star, "/a/b.pdf")).toBe(false);
    expect(robotsAllows(star, "/a/b.pdf?x=1")).toBe(true);
    expect(robotsAllows("", "/")).toBe(true);
  });
  it("sitemap из robots", () => { expect(sitemapsOf(txt)).toEqual(["https://x.lv/sitemap.xml"]); });
});

describe("HTML-парсер", () => {
  it("title, lang, JSON-LD, пропуск script/style в тексте", () => {
    const p = parseHtml('<html lang="lv"><head><title>Привет &amp; мир</title><script type="application/ld+json">{"@type":"Organization"}</script></head><body><h1>A</h1><script>var x="<b>";</script><p>Один два три</p></body></html>');
    expect(p.title).toBe("Привет & мир");
    expect(p.htmlLang).toBe("lv");
    expect(p.scripts[0].type).toBe("application/ld+json");
    expect(p.bodyText).toContain("Один два три");
    expect(p.bodyText).not.toContain("var x");
  });
});

const SITE = "https://demo.example";
function fixtureDeps(pages: Record<string, { status?: number; type?: string; body: string }>, seen: string[] = []): CrawlDeps {
  return { fetchDocument: async (url) => {
    seen.push(url);
    const p = pages[new URL(url).pathname];
    return { status: p ? p.status ?? 200 : 404, finalUrl: url, contentType: p?.type ?? "text/html", body: p?.body ?? "", redirectCount: 0, xRobotsTag: null };
  } };
}
const page = (title: string, extra = "") => `<html lang="lv"><head><title>${title}</title><meta name="viewport" content="width=device-width"><meta name="description" content="Описание страницы, достаточно длинное, чтобы быть полезным посетителю сайта и поиску."></head><body><h1>${title}</h1>${extra}</body></html>`;

describe("краулер: находки", () => {
  it("https-only, без логина и порта", () => {
    expect(normalizeSeoAuditUrl("demo.lv")).toBe("https://demo.lv/");
    expect(() => normalizeSeoAuditUrl("http://demo.lv")).toThrow(SeoAuditError);
    expect(() => normalizeSeoAuditUrl("https://u:p@demo.lv")).toThrow(SeoAuditError);
    expect(() => normalizeSeoAuditUrl("https://demo.lv:8443")).toThrow(SeoAuditError);
  });
  it("находит пустой title, дубликаты, битую ссылку, отсутствие sitemap; соблюдает robots", async () => {
    const seen: string[] = [];
    const deps = fixtureDeps({
      "/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /closed\n" },
      "/": { body: page("Главная страница сайта", '<a href="/a">a</a><a href="/b">b</a><a href="/missing">m</a><a href="/closed">c</a><a href="https://other.example/x">ext</a>') },
      "/a": { body: page("Одинаковый заголовок") },
      "/b": { body: page("Одинаковый заголовок") },
    }, seen);
    const r = await crawlSite(SITE, { deps });
    const codes = r.findings.map((f) => f.code);
    expect(codes).toContain("duplicate-title");
    expect(codes).toContain("internal-link-http-error");
    expect(codes).toContain("sitemap-missing");
    expect(codes).toContain("robots-blocked-page");
    expect(seen.some((u) => u.endsWith("/closed"))).toBe(false);
    expect(seen.some((u) => u.includes("other.example"))).toBe(false);
    expect(r.pages.length).toBeGreaterThanOrEqual(3);
  });
  it("лимит страниц", async () => {
    const links = Array.from({ length: 30 }, (_, i) => `<a href="/p${i}">p</a>`).join("");
    const pages: Record<string, { body: string; type?: string }> = { "/robots.txt": { type: "text/plain", body: "" }, "/": { body: page("Главная", links) } };
    for (let i = 0; i < 30; i++) pages[`/p${i}`] = { body: page(`Страница ${i}`) };
    const r = await crawlSite(SITE, { deps: fixtureDeps(pages), maxPages: 5 });
    expect(r.pages).toHaveLength(5);
    expect(r.coverage.complete).toBe(false);
    expect(r.coverage.reason).toBe("page-limit");
  });
  it("robots недоступен → обход остановлен", async () => {
    const r = await crawlSite(SITE, { deps: fixtureDeps({ "/robots.txt": { status: 500, body: "" } }) });
    expect(r.pages).toHaveLength(0);
    expect(r.findings[0].code).toBe("robots-unavailable");
  });
  it("лимит времени", async () => {
    let t = 0;
    const deps: CrawlDeps = { fetchDocument: async (u) => { t++; if (t > 2) await new Promise((r) => setTimeout(r, 30)); const p = new URL(u).pathname; return { status: p === "/" || p === "/robots.txt" ? 200 : 404, finalUrl: u, contentType: p === "/robots.txt" ? "text/plain" : "text/html", body: p === "/" ? page("Г", '<a href="/x">x</a>') : "", redirectCount: 0, xRobotsTag: null }; } };
    const r = await crawlSite(SITE, { deps, maxDurationMs: 1 });
    expect(r.coverage.complete).toBe(false);
  });
});

describe("краулер: SSRF через safeFetch", () => {
  const PUBLIC = "93.184.216.34";
  const dns = (map: Record<string, string>): Resolver => async (h) => { const a = map[h]; if (!a) throw new Error("ENOTFOUND"); return [{ address: a, family: 4 }]; };
  const mkTransport = (routes: Record<string, { status: number; headers?: Record<string, string>; body?: string }>, seen: string[]): Transport => async (r) => {
    seen.push(r.url.href);
    const o = routes[r.url.href] ?? { status: 404 };
    return { status: o.status, headers: o.headers ?? { "content-type": "text/html" }, body: Buffer.from(o.body ?? "") };
  };
  it("сайт, чьё имя указывает на внутренний адрес, не запрашивается: понятная ошибка", async () => {
    const seen: string[] = [];
    const deps = safeCrawlDeps({ resolver: dns({ "evil.example": "10.0.0.5" }), transport: mkTransport({}, seen) });
    await expect(crawlSite("https://evil.example/", { deps })).rejects.toMatchObject({ name: "SeoAuditError", code: "blocked" });
    expect(seen).toEqual([]);
  });
  it("прямой IP метаданных и localhost закрыты", async () => {
    for (const u of ["https://169.254.169.254/", "https://localhost/", "https://[::1]/"]) {
      const seen: string[] = [];
      await expect(crawlSite(u, { deps: safeCrawlDeps({ resolver: dns({}), transport: mkTransport({}, seen) }) })).rejects.toBeInstanceOf(SeoAuditError);
      expect(seen).toEqual([]);
    }
  });
  it("редирект на внутренний адрес внутри обхода не выполняется", async () => {
    const seen: string[] = [];
    const routes = {
      "https://ok.example/robots.txt": { status: 200, headers: { "content-type": "text/plain" }, body: "" },
      "https://ok.example/": { status: 200, body: page("Главная", '<a href="/go">go</a>') },
      "https://ok.example/go": { status: 302, headers: { location: "http://169.254.169.254/latest" } },
    };
    const deps = safeCrawlDeps({ resolver: dns({ "ok.example": PUBLIC }), transport: mkTransport(routes, seen) });
    const r = await crawlSite("https://ok.example/", { deps });
    expect(seen.some((s) => s.includes("169.254"))).toBe(false);
    expect(r.findings.some((f) => f.code === "page-unavailable")).toBe(true);
  });
});

describe("A/B контента: вердикт кодом", () => {
  const cfg = abDefaults("save_rate");
  it("мало охвата или дней — «пока неясно» с тем, чего не хватает", () => {
    const v = contentAbVerdict({ value: 0.02, n: 100, days: 5 }, { value: 0.05, n: 100, days: 5 }, cfg);
    expect(v.verdict).toBe("unclear");
    expect(v.need?.n).toBeGreaterThan(0);
    expect(contentAbVerdict({ value: 0.02, n: 900, days: 1 }, { value: 0.05, n: 900, days: 1 }, cfg).verdict).toBe("unclear");
  });
  it("B заметно лучше при достаточном охвате → «Работает», победитель B", () => {
    const v = contentAbVerdict({ value: 0.02, n: 4000, days: 5 }, { value: 0.04, n: 4000, days: 5 }, cfg, { finished: true });
    expect(v.verdict).toBe("works");
    expect(v.winner).toBe("B");
    expect(v.lift).toBeCloseTo(1, 5);
  });
  it("B хуже → «Не работает»; разница в пределах случайного → неясно", () => {
    expect(contentAbVerdict({ value: 0.04, n: 4000, days: 5 }, { value: 0.02, n: 4000, days: 5 }, cfg, { finished: true }).verdict).toBe("doesnt");
    const close = contentAbVerdict({ value: 0.02, n: 600, days: 5 }, { value: 0.03, n: 600, days: 5 }, cfg, { finished: true });
    expect(close.verdict).toBe("unclear");
  });
  it("нет статистики к концу срока → «нет данных»", () => {
    expect(contentAbVerdict(null, null, cfg, { finished: true }).verdict).toBe("no_data");
  });
  it("формулы метрик и z", () => {
    expect(metricOf("save_rate", { reach: 1000, saves: 50, shares: 0, interactions: 0 })).toEqual({ value: 0.05, n: 1000 });
    expect(metricOf("engagement_rate", { reach: 0, saves: 0, shares: 0, interactions: 5 }).value).toBe(0);
    expect(twoProportionZ(20, 1000, 40, 1000)).toBeGreaterThan(2);
    expect(twoProportionZ(0, 0, 1, 1)).toBeNull();
  });
});
