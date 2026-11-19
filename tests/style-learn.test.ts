/**
 * Brand style learning from the brand's own Instagram + «Правки для ИИ» + owner edits that learning never overwrites.
 * Fake Graph API and image CDN, fixture Claude; no network.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();

let dbm: typeof import("@/lib/db"), client: typeof import("@/lib/ai/client"), envm: typeof import("@/lib/env");
let brand: typeof import("@/lib/content/carousel/brand"), run: typeof import("@/lib/content/style-learn-run"), conns: typeof import("@/lib/content/publish/connections");
let igm: typeof import("@/lib/instagram"), sp: typeof import("@/lib/content/style-pack"), legacy: typeof import("@/lib/ai/legacy");
const actor = { kind: "user" as const, id: "00000000-0000-0000-0000-0000000000aa" };
const useKey = () => { process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache(); };
const noKey = () => { delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache(); };

let NAVY: Buffer;
const posts = Array.from({ length: 12 }, (_, i) => ({
  id: `m${i}`, caption: i % 2 ? "AUKSTS ŪDENS PĒC TRENIŅA ❄️ Piņķi #polarrecoveryclub #coldplunge" : "Ice talk ar @guest. Pieraksties! #polarrecoveryclub",
  media_type: i % 3 === 0 ? "CAROUSEL_ALBUM" : i % 3 === 1 ? "VIDEO" : "IMAGE", media_product_type: i % 3 === 1 ? "REELS" : "FEED",
  media_url: `https://cdn.example/${i}.jpg`, thumbnail_url: `https://cdn.example/${i}t.jpg`, permalink: `https://instagram.com/p/${i}`,
  timestamp: "2026-11-01T10:00:00+0000", like_count: 10 + i * 5, comments_count: i,
  ...(i % 3 === 0 ? { children: { data: [{ media_type: "IMAGE", media_url: `https://cdn.example/${i}a.jpg` }, { media_type: "IMAGE", media_url: `https://cdn.example/${i}b.jpg` }] } } : {}),
}));
const graphCalls: string[] = [];

beforeAll(async () => {
  dbm = await import("@/lib/db");
  client = await import("@/lib/ai/client");
  envm = await import("@/lib/env");
  await import("@/lib/ai");
  brand = await import("@/lib/content/carousel/brand");
  run = await import("@/lib/content/style-learn-run");
  conns = await import("@/lib/content/publish/connections");
  igm = await import("@/lib/instagram");
  sp = await import("@/lib/content/style-pack");
  legacy = await import("@/lib/ai/legacy");
  // navy picture with a teal label and white headline block
  NAVY = await sharp({ create: { width: 540, height: 675, channels: 3, background: "#0B2A5B" } })
    .composite([{ input: await sharp({ create: { width: 200, height: 50, channels: 3, background: "#3CC8C8" } }).png().toBuffer(), left: 40, top: 60 },
      { input: await sharp({ create: { width: 400, height: 120, channels: 3, background: "#FFFFFF" } }).png().toBuffer(), left: 40, top: 140 }]).jpeg().toBuffer();
  igm.setFetch((async (url: string | URL) => {
    graphCalls.push(String(url));
    return new Response(JSON.stringify({ data: posts }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  run.setImageFetch(async () => NAVY);
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  graphCalls.length = 0;
  client.setFixtureClient(null);
  noKey();
});

const connect = () => conns.saveConnection({ business: "polar", channel: "instagram", externalId: "17841400000000001", username: "polar_recovery_club", token: "IGQ-secret-token-0123456789", scopes: conns.PUBLISH_SCOPES.instagram, status: "active" });

describe("«Правки для ИИ» and owner-set palette", () => {
  it("notes are stored with the kit and reach the prompts", async () => {
    await brand.saveKit("polar", { aiNotes: "Меньше текста на обложке. Логотип только на последнем слайде." }, actor);
    const kit = await brand.getKit("polar");
    expect(kit.aiNotes).toMatch(/Меньше текста/u);
    expect(brand.kitForPrompt(kit).ownerCorrections).toMatch(/Логотип только/u);
    const b = await brand.loadBrand("polar");
    expect(legacy.brandSystemPrompt(b)).toMatch(/Правки владельца.*Меньше текста/u);
  });
  it("re-saving the shown palette is not an owner edit; a changed palette is", async () => {
    const kit = await brand.getKit("polar");
    await brand.saveKit("polar", { palette: kit.palette }, actor);
    expect(((await brand.loadBrand("polar")).kitAssets as { palette?: unknown }).palette).toBeUndefined();
    await brand.saveKit("polar", { palette: ["#111111", "#FF5500"] }, actor);
    expect((await brand.getKit("polar")).palette).toEqual(["#111111", "#FF5500"]);
    await brand.applyBrandStyle("polar", actor);
    expect((await brand.getKit("polar")).palette).toEqual(sp.packPaletteList(sp.POLAR_STYLE));
  });
});

describe("learning from Instagram", () => {
  it("without a connection: a clear error, state failed", async () => {
    await expect(run.learnBrandStyle("polar", actor)).rejects.toThrow(/Instagram этого бренда не подключён/u);
    expect((await run.learnState("polar")).status).toBe("failed");
  });

  it("without a key: rule-based pack (palette from the pixels, caption habits), applied automatically; the token never leaves", async () => {
    await connect();
    expect(await run.brandsToLearn("startup")).toEqual(["polar"]);
    const v = await run.learnBrandStyle("polar", actor);
    expect(v.source).toBe("rules");
    expect(v.posts).toBe(12);
    expect(graphCalls[0]).toMatch(/\/17841400000000001\/media/u);
    expect(v.stats.language).toBe("lv");
    expect(v.best[0]!.id).toBe("m11");
    const kit = await brand.getKit("polar");
    expect(kit.style.palette.surface.toUpperCase()).toBe(v.pack.palette.surface);
    expect(kit.style.palette.surface).toMatch(/^#0[89AB]2[0-9A-F]5[0-9A-F]$/u);
    expect(await run.brandsToLearn("startup")).toEqual([]);
    expect(await run.brandsToLearn("weekly")).toEqual(["polar"]);
    const st = JSON.stringify(await run.learnState("polar"));
    expect(st).not.toContain("IGQ-secret-token");
    // sheets of the run are not left behind
    const live = await dbm.db().select().from(dbm.schema.assets);
    expect(live.filter((a) => a.originalName?.startsWith("ig-style-") && !a.deletedAt)).toEqual([]);
  });

  it("with Claude: images (4 sheets max) + captions + owner notes go to the model; the learned pack is the base, owner edits stay on top", async () => {
    await connect();
    await brand.saveKit("polar", { aiNotes: "Меньше текста на обложке.", stylePack: { carousel: { caps: false } } }, actor);
    useKey();
    const { version: _v, label: _l, provisional: _p, ...rest } = sp.POLAR_STYLE;
    const learnedPack = { ...rest, palette: { ...rest.palette, accent: "#33DDDD" }, carousel: { ...rest.carousel, caps: true, decor: "none" as const } };
    const f = fixture(() => ({ pack: learnedPack, summary: "Тёмно-синие фоны, белые узкие заголовки капсом, бирюзовые метки. Коротко, по-латышски.", bestCommon: "Лучшие — Reels с гостями.", best: [{ n: 12, why: "гость" }] }));
    client.setFixtureClient(f.client);
    const v = await run.learnBrandStyle("polar", actor);
    expect(v.source).toBe("ai");
    expect(f.calls).toHaveLength(1);
    const text = promptText(f.calls[0]!);
    expect(text).toContain("Меньше текста на обложке");
    expect(text).toContain("editedSections");
    expect(text).not.toContain("IGQ-secret-token");
    const images = JSON.stringify(f.calls[0]!.params.messages).match(/"type":"image"/gu) ?? [];
    expect(images.length).toBeGreaterThan(0);
    expect(images.length).toBeLessThanOrEqual(4);
    const kit = await brand.getKit("polar");
    expect(kit.style.palette.accent).toBe("#33DDDD");       // learned
    expect(kit.style.carousel.decor).toBe("none");         // learned
    expect(kit.style.carousel.caps).toBe(false);           // owner's edit wins over learning
    expect(kit.styleOwnerSections).toEqual(["carousel"]);
    expect(kit.aiNotes).toBe("Меньше текста на обложке."); // never overwritten
    // the owner can go back to the code default or pick a version
    await brand.applyBrandStyle("polar", actor, { learned: null });
    expect((await brand.getKit("polar")).style.palette.accent).toBe(sp.POLAR_STYLE.palette.accent);
    await brand.applyBrandStyle("polar", actor, { learned: v.v });
    expect((await brand.getKit("polar")).style.palette.accent).toBe("#33DDDD");
  });
});

describe("AI montage frames", () => {
  it("frames → ≤ 4 labelled sheets; the gate decides; sheets are dropped after the run", async () => {
    const fr = await import("@/lib/video-editor/frames");
    const { setSetting, clearSettingsCache } = await import("@/lib/settings");
    const frames = Array.from({ length: 80 }, (_, i) => ({ t: i * 0.75, jpeg: NAVY }));
    const sheets = await fr.contactSheets(frames);
    expect(sheets.length).toBe(4);
    expect(sheets.flatMap((s) => s.times).length).toBe(64);
    const notConfirmed = await fr.storeSheets(sheets.slice(0, 1), { business: "polar", userId: actor.id, peopleFree: false });
    expect(notConfirmed.allowed).toEqual([]);
    await setSetting("pool.ai", { describePeopleless: true }, "polar"); clearSettingsCache();
    const ok = await fr.storeSheets(sheets.slice(0, 2), { business: "polar", userId: actor.id, peopleFree: true });
    expect(ok.allowed.length).toBe(2);
    await fr.dropSheets([...ok.assetIds, ...notConfirmed.assetIds]);
    const { aiMayShowAsset } = await import("@/lib/pool/gate");
    expect(await aiMayShowAsset(ok.assetIds[0])).toBe(false);
  });
});
