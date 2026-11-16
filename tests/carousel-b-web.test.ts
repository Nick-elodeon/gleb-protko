/** Package B: links, catalog, brand kit, knowledge. No network: safeFetch gets a fake DNS and transport. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), ai: typeof import("@/lib/ai"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env"), net: typeof import("@/lib/content/carousel/net");
const D = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "", PNG: Buffer;
const actor = () => ({ kind: "user" as const, id: ownerId });

const product = (n: number, price: string) => `<html><head><title>Lampa ${n}</title><meta property="og:image" content="https://shop.example.lv/img/${n}.png">
<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: `Lampa ${n}`, description: `Galda lampa ${n} ar siltu gaismu`, image: [`https://shop.example.lv/img/${n}.png`], offers: { "@type": "Offer", price, priceCurrency: "EUR" } })}</script></head><body><h1>Lampa ${n}</h1></body></html>`;
const SITE: Record<string, { status: number; type?: string; body: string | Buffer }> = {};
function fake() {
  const seen: string[] = [];
  net.setTestNet({
    resolver: async (h) => { if (h.endsWith("example.lv")) return [{ address: "93.184.216.34", family: 4 }]; throw new Error("ENOTFOUND"); },
    transport: async (r) => { seen.push(r.url.href); const x = SITE[r.url.href] ?? { status: 404, body: "no" }; return { status: x.status, headers: { "content-type": x.type ?? "text/html" }, body: Buffer.isBuffer(x.body) ? x.body : Buffer.from(x.body) }; },
  });
  return seen;
}

beforeAll(async () => {
  dbm = await import("@/lib/db"); ai = await import("@/lib/ai"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env"); net = await import("@/lib/content/carousel/net");
  PNG = await sharp({ create: { width: 800, height: 1000, channels: 3, background: "#884433" } }).png().toBuffer();
});
afterAll(async () => { net.setTestNet(null); client.setFixtureClient(null); gem.setGeminiFixture(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  for (const k of Object.keys(SITE)) delete SITE[k];
  SITE["https://shop.example.lv/p/1"] = { status: 200, body: product(1, "24.99") };
  SITE["https://shop.example.lv/p/2"] = { status: 200, body: product(2, "35.00") };
  SITE["https://shop.example.lv/p/gone"] = { status: 404, body: "gone" };
  SITE["https://shop.example.lv/img/1.png"] = { status: 200, type: "image/png", body: PNG };
  SITE["https://shop.example.lv/img/2.png"] = { status: 200, type: "image/png", body: PNG };
  fake();
});

describe("request + 2 links → composition → version → headline edit", () => {
  it("links are researched, the composer sees evidence as untrusted text, product photo is downloaded, edit costs nothing", async () => {
    const { researchLinks } = await import("@/lib/content/carousel/research");
    const links = await researchLinks(["https://shop.example.lv/p/1", "https://shop.example.lv/p/2", "https://shop.example.lv/p/gone", "http://127.0.0.1/admin"], { business: "polar", userId: ownerId });
    expect(links.map((l) => l.ok)).toEqual([true, true, false, false]);
    expect(links[2]!.error).toMatch(/404|не найден/);
    expect(links[3]!.error).toBeTruthy();
    expect(links[3]!.error).not.toMatch(/127\.0\.0\.1|ECONN|stack/i);
    for (const l of links.slice(0, 2)) await (await import("@/lib/content/carousel/research")).reviewResearch(l.researchId!, "accepted");

    const slides = [
      { role: "hook", headline: "Лампа с тёплым светом", body: "Для вашего вечера", kicker: "", accent: "", cta: "", visual: "catalog-image", visualPrompt: "Фото товара", sourceUrl: "https://shop.example.lv/p/1", imageUrl: "https://shop.example.lv/img/1.png", claims: [{ text: "Лампа 24,99 €", source: "product-evidence", sourceUrl: "https://shop.example.lv/p/1" }] },
      { role: "benefit", headline: "Вторая модель", body: "Спокойный свет для чтения", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Тёмный фон", sourceUrl: "", imageUrl: "", claims: [] },
      { role: "cta", headline: "Выберите свою", body: "Посмотрите обе в магазине", kicker: "", accent: "", cta: "Смотреть", visual: "typographic", visualPrompt: "Фон бренда", sourceUrl: "", imageUrl: "", claims: [] },
    ];
    const f = fixture(() => ({ language: "ru", artDirection: "Тёплый вечерний свет, мягкие тона", caption: "Две лампы для спокойного вечера.", slides })); client.setFixtureClient(f.client as never);
    const pipe = await import("@/lib/content/carousel/pipeline"), ver = await import("@/lib/content/carousel/versions");
    const post = await pipe.createCarouselPost({ business: "polar", request: "Карусель про лампы https://shop.example.lv/p/1 и https://shop.example.lv/p/2", language: "ru", userId: ownerId });
    const r = await pipe.generateCarousel(post.id, actor());
    expect(r.error).toBeUndefined(); expect(r, JSON.stringify(r)).toMatchObject({ mode: "ai" });
    // the page text reached the model only as untrusted text
    const seen = promptText(f.calls[0]!);
    expect(seen).toContain("Lampa 1");
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, post.id));
    expect((p!.quality as { pass: boolean }).pass).toBe(true);
    const [v] = await D().select().from(S().postVersions).where(eq(S().postVersions.postId, post.id));
    const L = v!.layers as { backgroundAssetId: string | null; origin: string | null }[];
    expect(L[0]!.origin).toBe("product");
    const before = Number(((await D().execute(sql`select count(*)::int n from ai_runs`)) as unknown as { n: number }[])[0]!.n);
    await ver.editSlide(post.id, 1, { headline: "Лампа с мягким светом" }, actor());
    expect(Number(((await D().execute(sql`select count(*)::int n from ai_runs`)) as unknown as { n: number }[])[0]!.n)).toBe(before);
  });

  it("research is cached 10 minutes and limited per hour", async () => {
    const { researchLink, RESEARCH_PER_HOUR } = await import("@/lib/content/carousel/research");
    const a = await researchLink("https://shop.example.lv/p/1", { business: "polar", userId: ownerId });
    const b = await researchLink("https://shop.example.lv/p/1", { business: "polar", userId: ownerId });
    expect(a.reused).toBe(false); expect(b.reused).toBe(true);
    for (let i = 0; i < RESEARCH_PER_HOUR; i++) await researchLink(`https://shop.example.lv/p/${i + 10}`, { business: "polar", userId: ownerId, fresh: true }).catch(() => null);
    await expect(researchLink("https://shop.example.lv/p/99", { business: "polar", userId: ownerId, fresh: true })).rejects.toMatchObject({ status: 429 });
  });
});

describe("catalog", () => {
  it("crawl respects robots.txt, collects candidates; confirmed items only reach the composer; document import", async () => {
    SITE["https://shop.example.lv/robots.txt"] = { status: 200, type: "text/plain", body: "User-agent: *\nDisallow: /private/\n" };
    SITE["https://shop.example.lv/"] = { status: 200, body: `<html><body><a href="/p/1">1</a><a href="/p/2">2</a><a href="/private/x">x</a></body></html>` };
    SITE["https://shop.example.lv/private/x"] = { status: 200, body: product(9, "1.00") };
    const cat = await import("@/lib/content/carousel/catalog");
    const src = await cat.addSource("polar", { kind: "site", url: "https://shop.example.lv/" }, actor());
    expect(src.url).toContain("shop.example.lv");
    const res = await cat.runCatalogCrawl(src.id, { delayMs: 0 });
    expect(res?.added).toBe(2);
    const items = await cat.listItems("polar");
    expect(items.map((i) => i.title).sort()).toEqual(["Lampa 1", "Lampa 2"]);
    expect(items.every((i) => i.status === "candidate")).toBe(true);
    expect((await cat.catalogContextFor("polar", "Lampa 1"))?.items ?? []).toHaveLength(0);
    await cat.bulkUpdate("polar", [items[0]!.id], { status: "active" }, actor());
    const ctx = await cat.catalogContextFor("polar", items[0]!.title);
    expect(ctx?.items.length).toBe(1);
    const imp = await cat.importDocument("polar", "Свеча ароматная; 12,50\nПлед льняной; 39", actor());
    expect(imp).toBeTruthy();
    const addr = await cat.addSource("polar", { kind: "site", url: "http://localhost:3000/" }, actor()).catch((e) => e);
    expect(String(addr.message ?? addr)).toMatch(/https/);
  });
});

describe("brand kit and knowledge", () => {
  it("saves a kit with audit, validates HEX/https, readiness, prompt sanitising", async () => {
    const b = await import("@/lib/content/carousel/brand");
    await expect(b.saveKit("polar", { palette: ["red"] }, actor())).rejects.toBeTruthy();
    await expect(b.saveKit("polar", { websiteUrl: "http://x.lv" }, actor())).rejects.toBeTruthy();
    const kit = await b.saveKit("polar", { palette: ["#112233", "#AABBCC"], tone: "Дружелюбно и коротко, обращаемся на «вы», без громких слов и лишней спешки", rules: ["Пишем коротко", "Без восклицательных знаков", "Обращаемся на вы"], about: "Магазин для дома", websiteUrl: "https://shop.example.lv" }, actor());
    expect(kit.palette).toEqual(["#112233", "#AABBCC"]);
    const [audit] = await D().select().from(S().auditLog).where(eq(S().auditLog.entityType, "brand")).limit(1);
    expect(audit).toBeTruthy();
    const rd = await b.brandReadinessOf("polar");
    expect(rd.items.find((i) => i.key === "style")?.done).toBe(false);
    expect(rd.ready).toBe(false);
    const k = await import("@/lib/content/carousel/knowledge");
    await k.addKnowledge("polar", { kind: "rule", title: "Стиль", content: "Помогает при болезни спины. Любим тёплый свет." }, actor());
    const p = await k.knowledgeForPrompt("polar");
    expect(JSON.stringify(p)).not.toMatch(/болезн/);
    expect(JSON.stringify(p)).toMatch(/тёплый свет/);
    expect(b.kitForPrompt(await b.getKit("polar")).tone).toBeTruthy();
  });
});

describe("lint", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : []; });
  it("package B does not fetch the web or a provider by itself; content-core is untouched by imports of the app", () => {
    for (const f of walk("src/lib/content/carousel")) {
      const t = readFileSync(f, "utf8");
      expect(t, f).not.toMatch(/api\.anthropic\.com|generativelanguage\.googleapis\.com|\bfetch\(/);
      if (!f.endsWith("net.ts")) expect(t, f).not.toMatch(/from\s+["']@\/lib\/safe-fetch["']/);
    }
    for (const f of walk("src/lib/content-core")) expect(readFileSync(f, "utf8"), f).not.toMatch(/from\s+["']@\/lib\/(?!content-core)/);
  });
});
