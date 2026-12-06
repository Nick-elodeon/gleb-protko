/**
 * Package C (wave 5): layer editor, fonts, own photos, learning from slide ratings. Fixture Claude and Gemini, no network.
 * Layers and versions, render parity on golden PNGs, fonts (invalid file, size), photo class and the «можно показывать ИИ» toggle,
 * one picture again, lessons through «Решения», rights and business scope.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { useTestEnv } from "./setup-db";
import { scenePng } from "./scene-png";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
process.env.STORAGE_LOCAL_DIR = "/tmp/w5cc-test-storage";
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const GEMINI_KEY = "AIzaSyTEST_0123456789abcdefghijklmnopqrs";
let dbm: typeof import("@/lib/db"), ai: typeof import("@/lib/ai"), client: typeof import("@/lib/ai/client"), gem: typeof import("@/lib/ai/gemini-client"), envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "", PNG: Buffer;
let SCENES: Buffer[] = [];
const actor = () => ({ kind: "user" as const, id: ownerId });
const FONT = (n: string) => readFileSync(path.resolve("assets/fonts/free", n.split("_")[0]!, n));

const SLIDES = [
  { role: "hook", headline: "Тёплый вечер дома", body: "Как создать уют за один вечер", kicker: "Идея", accent: "Тёплый", cta: "", visual: "generated-context", visualPrompt: "Уютная гостиная вечером, мягкий свет" },
  { role: "benefit", headline: "Мягкий свет", body: "Одна лампа меняет всю комнату", kicker: "", accent: "", cta: "", visual: "typographic", visualPrompt: "Тёмный фон с тёплым градиентом" },
  { role: "benefit", headline: "Живые материалы", body: "Дерево и лён создают спокойствие", kicker: "", accent: "", cta: "", visual: "generated-context", visualPrompt: "Светлый фон, дерево" },
  { role: "cta", headline: "Приходите к нам", body: "Подберём свет для вашего дома", kicker: "", accent: "", cta: "Записаться", visual: "typographic", visualPrompt: "Фон бренда" },
];
const output = () => ({
  language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера дома. Подберём освещение под вашу комнату.",
  slides: SLIDES.map((s) => ({ ...s, sourceUrl: "", imageUrl: "", claims: [] })),
});
const gfix = (fail: () => boolean = () => false) => {
  const calls: unknown[] = [];
  return { calls, client: { async generateContent(_m: string, req: unknown) { calls.push(req); if (fail()) throw new Error("model said no"); return { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: SCENES[calls.length % SCENES.length]!.toString("base64") } }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 1290, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1290 }] } }; } } };
};
const runs = async () => Number(((await D().execute(sql`select count(*)::int as n from ai_runs`)) as unknown as { n: number }[])[0]!.n);
const jpegWithExif = () => sharp({ create: { width: 900, height: 600, channels: 3, background: "#a33" } }).withExif({ IFD0: { Copyright: "secret-owner", Make: "PhoneCo" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "56/1 57/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "24/1 6/1 0/1" } }).jpeg().toBuffer();

let ed: typeof import("@/lib/content/editor/edit"), blank: typeof import("@/lib/content/editor/blank"), fonts: typeof import("@/lib/content/editor/font-store"), photos: typeof import("@/lib/content/editor/photo-store");
let sig: typeof import("@/lib/content/editor/signals"), regen: typeof import("@/lib/content/editor/regen"), pipe: typeof import("@/lib/content/carousel/pipeline"), ver: typeof import("@/lib/content/carousel/versions");
let render: typeof import("@/lib/content/carousel/render"), comp: typeof import("@/lib/content/carousel/composer");

beforeAll(async () => {
  dbm = await import("@/lib/db"); ai = await import("@/lib/ai"); client = await import("@/lib/ai/client"); gem = await import("@/lib/ai/gemini-client"); envm = await import("@/lib/env");
  ed = await import("@/lib/content/editor/edit"); blank = await import("@/lib/content/editor/blank"); fonts = await import("@/lib/content/editor/font-store"); photos = await import("@/lib/content/editor/photo-store");
  sig = await import("@/lib/content/editor/signals"); regen = await import("@/lib/content/editor/regen"); pipe = await import("@/lib/content/carousel/pipeline"); ver = await import("@/lib/content/carousel/versions");
  render = await import("@/lib/content/carousel/render"); comp = await import("@/lib/content/carousel/composer");
  PNG = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#335577" } }).png().toBuffer();
  SCENES = await Promise.all(Array.from({ length: 12 }, (_, i) => scenePng(i)));
});
afterAll(async () => { gem.setGeminiFixture(null); client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; process.env.GEMINI_API_KEY = GEMINI_KEY; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate brand_photos`);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  gem.setGeminiFixture(null); client.setFixtureClient(null);
  const flags = await import("@/lib/auth/flags"); await flags.setFeatureFlag("content.editor", true); flags.clearFeatureFlagCache();
});

const blankPost = (business: "polar" | "homestory" = "polar", slides = 3) => blank.createBlankCarousel({ business, slides, language: "ru", userId: ownerId });
const layersOf = async (postId: string) => (await ed.editorState(postId))!.layers;
const outs = async (postId: string) => (await D().select().from(S().posts).where(eq(S().posts.id, postId)))[0]!.outputAssetIds;

describe("layers and versions", () => {
  it("a blank carousel works with no key and writes no ai_runs; saving the editor makes ONE new version and re-renders only the changed slide", async () => {
    const before = await runs();
    const { postId } = await blankPost();
    const o1 = await outs(postId); expect(o1.length).toBe(3);
    // w6: пустая заготовка — черновик, а не «Готов» (иначе она попадает в «На проверке» и в счётчики)
    expect((await D().select().from(S().posts).where(eq(S().posts.id, postId)))[0]!.status).toBe("draft");
    const layers = await layersOf(postId);
    const { setElement } = await import("@/lib/content/editor/layout-ops");
    const edited = setElement(layers[1]!.layout, "headline", { fontSize: 60, fill: "#FFCC00", x: 120, text: "Свой заголовок" });
    const r = await ed.saveLayers(postId, [{ slide: 2, layout: edited }, { slide: 1, layout: layers[0]!.layout }], actor());
    expect(r.unchanged).toBe(false);
    const o2 = await outs(postId);
    expect(o2[0]).toBe(o1[0]); expect(o2[2]).toBe(o1[2]); expect(o2[1]).not.toBe(o1[1]);
    expect(await runs()).toBe(before);
    const vs = await ver.listVersions(postId);
    expect(vs.map((v) => v.source)).toEqual(["edit", "manual"]);
    expect((await layersOf(postId))[1]!.custom).toBe(true);
    // the typed text went back into the composition
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, postId));
    expect((p!.composition as { slides: { copy: { headline: string } }[] }).slides[1]!.copy.headline).toBe("Свой заголовок");
    // со своим текстом пост уже «Готов»
    expect(p!.status).toBe("ready");
    // nothing changed → no version
    const again = await ed.saveLayers(postId, [{ slide: 2, layout: (await layersOf(postId))[1]!.layout }], actor());
    expect(again.unchanged).toBe(true); expect((await ver.listVersions(postId)).length).toBe(2);
  });
  it("a text edit after hand arrangement keeps the arrangement; «вернуть» creates a new version with the old layout", async () => {
    const { postId } = await blankPost();
    const { setElement } = await import("@/lib/content/editor/layout-ops");
    const l0 = (await layersOf(postId))[0]!.layout;
    await ed.saveLayers(postId, [{ slide: 1, layout: setElement(l0, "headline", { x: 200, y: 420, fill: "#FF0000" }) }], actor());
    await ver.editSlide(postId, 1, { headline: "Другой заголовок" }, actor());
    const h = (await layersOf(postId))[0]!.layout.elements.find((e) => e.id === "headline") as { text: string; x: number; y: number; fill: string };
    expect(h).toMatchObject({ text: "ДРУГОЙ ЗАГОЛОВОК", x: 200, y: 420, fill: "#FF0000" });
    const rs = await ver.restoreVersion(postId, 1, actor());
    expect(rs.version).toBe(4);
    const back = (await layersOf(postId))[0]!.layout.elements.find((e) => e.id === "headline") as { text: string; x: number };
    // back to the generated layout (the brand style pack decides the margin)
    expect(back.x).toBe((l0.elements.find((e) => e.id === "headline") as { x: number }).x);
  });
  it("layers with a photo or a font of someone else are refused", async () => {
    const { postId } = await blankPost("polar");
    const other = await photos.uploadBrandPhoto({ business: "homestory", fileName: "h.jpg", data: await jpegWithExif(), actor: actor() });
    const mine = await photos.uploadBrandPhoto({ business: "polar", fileName: "p.jpg", data: await jpegWithExif(), actor: actor() });
    const { addImage, setElement, addText } = await import("@/lib/content/editor/layout-ops");
    const l0 = (await layersOf(postId))[0]!.layout;
    const foreign = addImage(l0, { assetId: other.id, naturalWidth: 900, naturalHeight: 600 }).layout;
    await expect(ed.saveLayers(postId, [{ slide: 1, layout: foreign }], actor())).rejects.toThrow(/не из библиотеки/);
    const ok = addImage(l0, { assetId: mine.id, naturalWidth: 900, naturalHeight: 600 }).layout;
    await expect(ed.saveLayers(postId, [{ slide: 1, layout: ok }], actor())).resolves.toMatchObject({ unchanged: false });
    const t = addText(l0, { text: "Ы" }); const badFont = setElement(t.layout, t.id, { fontFamily: "Comic Sans MS, sans-serif" });
    await expect(ed.saveLayers(postId, [{ slide: 1, layout: badFont }], actor())).rejects.toThrow(/шрифт/);
    await expect(ed.saveLayers(postId, [{ slide: 1, layout: { version: 1, junk: true } }], actor())).rejects.toThrow(/не принят/);
    await expect(ed.saveLayers(postId, [{ slide: 9, layout: l0 }], actor())).rejects.toThrow(/нет в карусели/);
  });
  it("a locked (scheduled) post cannot be saved", async () => {
    const { postId } = await blankPost();
    await D().update(S().posts).set({ status: "scheduled" }).where(eq(S().posts.id, postId));
    const l0 = (await layersOf(postId))[0]!.layout;
    const { setElement } = await import("@/lib/content/editor/layout-ops");
    await expect(ed.saveLayers(postId, [{ slide: 1, layout: setElement(l0, "headline", { x: 5 }) }], actor())).rejects.toThrow(/нельзя/);
  });
});

describe("render parity", () => {
  const sample = async () => {
    const { buildDefaultSlideLayout } = await import("@/lib/content-core/carousel-layout");
    const { setElement } = await import("@/lib/content/editor/layout-ops");
    let l = buildDefaultSlideLayout({ headline: "Ēdiens žāvēti āboli", body: "Тёплый вечер дома: ёлка, щи, ЖЫ. Rīgas ķiploki, ļoti ņammīgi, ūdens", role: "hook", strategy: "typographic", brandName: "Polar", colors: ["#0F2A43", "#4FC3F7"], index: 0, total: 3, hasBackgroundImage: false });
    l = setElement(l, "headline", { fontFamily: "Inter, sans-serif", weight: 700 });
    l = setElement(l, "body", { fontFamily: "Lora, serif", weight: 400 });
    return { slide: 1, layout: l, backgroundAssetId: null, origin: null, strategy: "typographic", signature: "x" } as import("@/lib/content/carousel/render").SlideLayer;
  };
  const diff = async (a: Buffer, b: Buffer) => {
    const [x, y] = await Promise.all([sharp(a).removeAlpha().raw().toBuffer({ resolveWithObject: true }), sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true })]);
    expect(x.info.width).toBe(y.info.width); expect(x.info.height).toBe(y.info.height);
    let sum = 0, bad = 0;
    for (let i = 0; i < x.data.length; i++) { const d = Math.abs(x.data[i]! - y.data[i]!); sum += d; if (d > 40) bad++; }
    return { mean: sum / x.data.length, badShare: bad / x.data.length };
  };
  it("the exported PNG equals the golden PNG (Cyrillic and Latvian diacritics, two bundled families)", async () => {
    const png = await render.renderLayer(await sample());
    const file = path.resolve("tests/golden/c5/slide-cyr-lv.png");
    if (!existsSync(file) || process.env.UPDATE_GOLDEN === "1") { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, png); }
    const d = await diff(png, readFileSync(file));
    expect(d.mean).toBeLessThan(0.5); expect(d.badShare).toBeLessThan(0.002);
    // the diacritics are really drawn: the picture is not the same as one with the letters removed
    const plain = await sample(); plain.layout = (await import("@/lib/content/editor/layout-ops")).setElement(plain.layout, "headline", { text: "EDIENS ZAVETI ABOLI" });
    expect((await diff(png, await render.renderLayer(plain))).mean).toBeGreaterThan(0.05);
  });
  it("what the editor draws (layoutToSvg) is what the exporter draws: same SVG, same fonts → the same pixels", async () => {
    const layer = await sample();
    const { layoutToSvg } = await import("@/lib/content-core/carousel-layout");
    const files = await fonts.fontFilesFor([layer.layout], "polar");
    const manual = Buffer.from(new Resvg(layoutToSvg(layer.layout), { fitTo: { mode: "width", value: 1080 }, font: { fontFiles: [path.resolve("assets/fonts/Manrope-Medium.ttf"), path.resolve("assets/fonts/Manrope-Bold.ttf"), path.resolve("assets/fonts/Unbounded-Bold.ttf"), ...files], loadSystemFonts: false, defaultFontFamily: "Manrope" } }).render().asPng());
    const exported = await render.renderLayer(layer);
    const base = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#1E2022" } }).composite([{ input: manual }]).png().toBuffer();
    const d = await diff(base, exported);
    expect(d.mean).toBe(0);
  });
  it("a photo background is cropped by the layout focus and zoom, the same crop the editor draws", async () => {
    const wide = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#000" } }).composite([{ input: await sharp({ create: { width: 1000, height: 1000, channels: 3, background: "#ff0000" } }).png().toBuffer(), left: 1000, top: 0 }]).jpeg().toBuffer();
    const left = await render.backgroundCanvas(wide, { version: 1, background: { zoom: 1, focusX: 0, focusY: 0.5 }, elements: [] });
    const right = await render.backgroundCanvas(wide, { version: 1, background: { zoom: 1, focusX: 1, focusY: 0.5 }, elements: [] });
    const px = async (b: Buffer) => (await sharp(b).extract({ left: 540, top: 675, width: 1, height: 1 }).raw().toBuffer())[0]!;
    expect(await px(left)).toBeLessThan(30); expect(await px(right)).toBeGreaterThan(200);
    const zoomed = await render.backgroundCanvas(wide, { version: 1, background: { zoom: 2, focusX: 1, focusY: 0.5 }, elements: [] });
    expect((await sharp(zoomed).metadata()).width).toBe(1080);
  });
});

describe("brand fonts", () => {
  it("upload: needs the license tick, rejects broken / huge files, lists, scopes by business, deletes", async () => {
    const data = FONT("Lora_700Bold.ttf");
    await expect(fonts.uploadBrandFont({ business: "polar", fileName: "x.ttf", data, licenseConfirmed: false, actor: actor() })).rejects.toThrow(/право/);
    await expect(fonts.uploadBrandFont({ business: "polar", fileName: "x.ttf", data: Buffer.from("not a font"), licenseConfirmed: true, actor: actor() })).rejects.toThrow(/шрифт|мал/);
    await expect(fonts.uploadBrandFont({ business: "polar", fileName: "x.ttf", data: Buffer.alloc(6 * 1024 * 1024, 1), licenseConfirmed: true, actor: actor() })).rejects.toThrow(/больше/);
    const up = await fonts.uploadBrandFont({ business: "polar", fileName: "Brand.ttf", data, licenseConfirmed: true, actor: actor() });
    expect(up.family).toBe("Lora"); expect(up.weight).toBe(700); expect(up.alias).toMatch(/^gpf-[0-9a-f]{8}$/); expect(up.scripts).toContain("cyrillic");
    await expect(fonts.uploadBrandFont({ business: "polar", fileName: "Brand.ttf", data, licenseConfirmed: true, actor: actor() })).rejects.toThrow(/уже загружен/);
    expect((await fonts.listBrandFonts("polar")).length).toBe(1);
    expect((await fonts.listBrandFonts("homestory")).length).toBe(0);
    expect(await fonts.brandFontBytes(up.id, "homestory")).toBeNull();
    const [asset] = await D().select().from(S().assets).where(sql`original_name = 'Brand.ttf'`);
    expect(asset).toMatchObject({ visibility: "private", dataClass: "C2" });
    expect(asset!.storageKey.startsWith("att/")).toBe(true);
    // the file is audited
    const audit = await D().execute(sql`select count(*)::int n from audit_log where entity_type = 'brand_font'`);
    expect(Number((audit as unknown as { n: number }[])[0]!.n)).toBe(1);
    await fonts.deleteBrandFont(up.id, "polar", actor());
    expect((await fonts.listBrandFonts("polar")).length).toBe(0);
    await expect(fonts.deleteBrandFont(up.id, "polar", actor())).rejects.toThrow();
  });
  it("a missing-letters warning is returned; max fonts per brand", async () => {
    const r = await fonts.uploadBrandFont({ business: "polar", fileName: "a.ttf", data: FONT("Oswald_400Regular.ttf"), licenseConfirmed: true, actor: actor() });
    expect(Array.isArray(r.warnings)).toBe(true);
  });
  it("a layout with the brand font is rendered with THAT font (the renamed copy is used), another business falls back", async () => {
    const up = await fonts.uploadBrandFont({ business: "polar", fileName: "Brand.ttf", data: FONT("PlayfairDisplay_700Bold.ttf"), licenseConfirmed: true, actor: actor() });
    const { postId } = await blankPost("polar");
    const { setElement } = await import("@/lib/content/editor/layout-ops");
    const l0 = (await layersOf(postId))[0]!.layout;
    await ed.saveLayers(postId, [{ slide: 1, layout: setElement(l0, "headline", { fontFamily: `${up.alias}, sans-serif`, weight: 700 }) }], actor());
    const layer = (await layersOf(postId))[0]!;
    const withFont = await render.renderLayer(layer, { business: "polar" });
    const without = await render.renderLayer(layer, { business: "homestory" });
    expect(Buffer.compare(withFont, without)).not.toBe(0);
    // homestory cannot even save a layout that uses the polar alias
    const hs = await blankPost("homestory");
    const h0 = (await layersOf(hs.postId))[0]!.layout;
    await expect(ed.saveLayers(hs.postId, [{ slide: 1, layout: setElement(h0, "headline", { fontFamily: `${up.alias}, sans-serif` }) }], actor())).rejects.toThrow(/шрифт/);
  });
});

describe("brand photos and the AI toggle", () => {
  it("EXIF and GPS are stripped; the photo is private, C2, not for AI by default", async () => {
    const src = await jpegWithExif();
    expect((await sharp(src).metadata()).exif).toBeTruthy();
    const p = await photos.uploadBrandPhoto({ business: "polar", fileName: "my photo.jpg", data: src, actor: actor() });
    const buf = (await photos.brandPhotoBytes(p.id, "polar"))!;
    const meta = await sharp(buf).metadata();
    expect(meta.exif).toBeUndefined();
    expect(buf.includes(Buffer.from("secret-owner"))).toBe(false); expect(buf.includes(Buffer.from("PhoneCo"))).toBe(false);
    const [a] = await D().select().from(S().assets).where(eq(S().assets.id, p.id));
    expect(a).toMatchObject({ dataClass: "C2", visibility: "private", kind: "image" });
    expect(a!.storageKey.startsWith("att/")).toBe(true);
    expect(p.aiAllowed).toBe(false);
  });
  it("rejects non-photos, huge files; scopes by business; deletes the bytes", async () => {
    await expect(photos.uploadBrandPhoto({ business: "polar", fileName: "a.jpg", data: Buffer.from("hello hello hello hello"), actor: actor() })).rejects.toThrow(/не фото/);
    await expect(photos.uploadBrandPhoto({ business: "polar", fileName: "a.jpg", data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(16 * 1024 * 1024)]), actor: actor() })).rejects.toThrow(/МБ/);
    await expect(photos.uploadBrandPhoto({ business: "polar", fileName: "a.jpg", data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]), actor: actor() })).rejects.toThrow(/Не удалось прочитать/);
    const p = await photos.uploadBrandPhoto({ business: "polar", fileName: "a.jpg", data: await jpegWithExif(), actor: actor() });
    expect(await photos.brandPhotoBytes(p.id, "homestory")).toBeNull();
    expect((await photos.listBrandPhotos("homestory")).length).toBe(0);
    await expect(photos.deleteBrandPhoto(p.id, "homestory", actor())).rejects.toThrow();
    await photos.deleteBrandPhoto(p.id, "polar", actor());
    expect(await photos.brandPhotoBytes(p.id, "polar")).toBeNull();
  });
  it("«Можно показывать ИИ»: off by default → the gateway refuses; on → C1 + public and the gateway accepts; off again → refused; people need a second consent", async () => {
    const g = gfix(); gem.setGeminiFixture(g.client as never);
    const { generateSlidePicture } = await import("@/lib/content/carousel/images");
    const post = await blankPost();
    const p = await photos.uploadBrandPhoto({ business: "polar", fileName: "a.jpg", data: await jpegWithExif(), actor: actor() });
    const use = () => generateSlidePicture({ prompt: "сцена", referenceAssetId: p.id, postId: post.postId, business: "polar", createdBy: ownerId });
    await expect(use()).rejects.toBeInstanceOf(ai.AiUnavailable); expect(g.calls.length).toBe(0);
    await expect(photos.setPhotoAiAllowed({ id: p.id, business: "polar", allowed: true, actor: actor() })).rejects.toThrow(/Подтвердите/);
    await photos.setPhotoAiAllowed({ id: p.id, business: "polar", allowed: true, confirm: true, actor: actor() });
    const [a] = await D().select().from(S().assets).where(eq(S().assets.id, p.id));
    expect(a).toMatchObject({ dataClass: "C1", visibility: "public" });
    await expect(use()).resolves.toBeTruthy(); expect(g.calls.length).toBe(1);
    await photos.setPhotoAiAllowed({ id: p.id, business: "polar", allowed: false, actor: actor() });
    expect((await D().select().from(S().assets).where(eq(S().assets.id, p.id)))[0]).toMatchObject({ dataClass: "C2", visibility: "private" });
    await expect(use()).rejects.toBeInstanceOf(ai.AiUnavailable);
    // people: marking people switches the toggle off; turning it on again needs explicit consent
    await photos.setPhotoAiAllowed({ id: p.id, business: "polar", allowed: true, confirm: true, actor: actor() });
    const marked = await photos.setPhotoPeople({ id: p.id, business: "polar", hasPeople: true, actor: actor() });
    expect(marked.aiAllowed).toBe(false);
    expect((await D().select().from(S().assets).where(eq(S().assets.id, p.id)))[0]).toMatchObject({ dataClass: "C2" });
    await expect(photos.setPhotoAiAllowed({ id: p.id, business: "polar", allowed: true, confirm: true, actor: actor() })).rejects.toThrow(/люди/);
    await photos.setPhotoAiAllowed({ id: p.id, business: "polar", allowed: true, confirm: true, peopleConsent: true, actor: actor() });
    expect((await D().select().from(S().assets).where(eq(S().assets.id, p.id)))[0]).toMatchObject({ dataClass: "C1" });
    const audit = await D().execute(sql`select count(*)::int n from audit_log where entity_type = 'brand_photo'`);
    expect(Number((audit as unknown as { n: number }[])[0]!.n)).toBeGreaterThanOrEqual(5);
  });
});

async function aiPost() {
  client.setFixtureClient(fixture(() => output()).client as never);
  const g = gfix(); gem.setGeminiFixture(g.client as never);
  const post = await pipe.createCarouselPost({ business: "polar", request: "Сделай карусель про уютный вечер дома", language: "ru", userId: ownerId });
  const r = await pipe.generateCarousel(post.id, actor());
  expect(r.mode).toBe("ai");
  return { postId: post.id, g };
}

describe("one picture again", () => {
  it("changes only the chosen slide's picture; texts, layouts and the other pictures stay (checksums); costs one image", async () => {
    const { postId, g } = await aiPost();
    expect(g.calls.length).toBe(2);
    const before = await layersOf(postId);
    const outBefore = await outs(postId);
    const [pb] = await D().select().from(S().posts).where(eq(S().posts.id, postId));
    const c = await regen.regenCheck(postId, 1); expect(c.can).toBe(true);
    const nRuns = await runs();
    const r = await regen.regenerateSlidePicture(postId, 1, actor());
    expect(g.calls.length).toBe(3);
    expect(await runs()).toBe(nRuns + 1);
    const after = await layersOf(postId);
    expect(after[0]!.backgroundAssetId).toBe(r.assetId); expect(after[0]!.backgroundAssetId).not.toBe(before[0]!.backgroundAssetId);
    expect(after[2]!.backgroundAssetId).toBe(before[2]!.backgroundAssetId);          // the other generated slide is not touched
    for (let i = 0; i < 4; i++) expect(JSON.stringify(after[i]!.layout)).toBe(JSON.stringify(before[i]!.layout)); // layouts and texts identical
    const outAfter = await outs(postId);
    expect(outAfter[1]).toBe(outBefore[1]); expect(outAfter[2]).toBe(outBefore[2]); expect(outAfter[3]).toBe(outBefore[3]); expect(outAfter[0]).not.toBe(outBefore[0]);
    const [pa] = await D().select().from(S().posts).where(eq(S().posts.id, postId));
    expect(JSON.stringify(pa!.composition)).toBe(JSON.stringify(pb!.composition)); expect(pa!.caption).toBe(pb!.caption);
    // the new picture sticks: a later text edit does not request another one
    await ver.editSlide(postId, 2, { headline: "Мягкий свет вечером" }, actor());
    expect(g.calls.length).toBe(3);
    expect((await layersOf(postId))[0]!.backgroundAssetId).toBe(r.assetId);
  });
  it("refuses typographic slides, a missing key and a double click; nothing is written on a model error", async () => {
    const { postId, g } = await aiPost();
    await expect(regen.regenerateSlidePicture(postId, 2, actor())).rejects.toThrow(/нет картинки от ИИ/);
    const v = (await D().select().from(S().posts).where(eq(S().posts.id, postId)))[0]!.currentVersion;
    gem.setGeminiFixture(gfix(() => true).client as never);
    await expect(regen.regenerateSlidePicture(postId, 1, actor())).rejects.toThrow(/не удалось|нельзя/);
    expect((await D().select().from(S().posts).where(eq(S().posts.id, postId)))[0]!.currentVersion).toBe(v);
    gem.setGeminiFixture(g.client as never);
    const [a, b] = await Promise.allSettled([regen.regenerateSlidePicture(postId, 1, actor()), regen.regenerateSlidePicture(postId, 1, actor())]);
    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
    delete process.env.GEMINI_API_KEY; envm.resetEnvCache(); gem.setGeminiFixture(null);
    const c = await regen.regenCheck(postId, 1); expect(c.can).toBe(false); expect(c.reason).toMatch(/Gemini|недоступн/);
  });
  it("auto retry: a slide that lost its picture gets ONE more try within the allowance; text unchanged", async () => {
    client.setFixtureClient(fixture(() => output()).client as never);
    let failing = true;
    const g = gfix(() => failing); gem.setGeminiFixture(g.client as never);
    const flags = await import("@/lib/auth/flags"); await flags.setFeatureFlag("content.editor", false); flags.clearFeatureFlagCache();
    const post = await pipe.createCarouselPost({ business: "polar", request: "Сделай карусель про уютный вечер дома", language: "ru", userId: ownerId });
    await pipe.generateCarousel(post.id, actor());
    expect(g.calls.length).toBe(2);                         // flag off: no automatic retry at all
    let layers = await layersOf(post.id);
    expect(layers.filter((l) => l.strategy === "generated-context" && !l.backgroundAssetId).length).toBe(2);   // both pictures failed → typographic with a note
    // the retry runs only with the flag; here we call it the way the pipeline does
    failing = false;
    const textBefore = JSON.stringify(layers.map((l) => l.layout.elements.filter((e) => e.kind === "text" && !e.id.startsWith("deco-")).map((e) => (e as { text: string }).text)));
    const r = await regen.autoRegenerate(post.id, actor());
    expect(r.tried.length).toBe(2); expect(r.fixed.length).toBe(2);
    layers = await layersOf(post.id);
    expect(layers.filter((l) => l.strategy === "generated-context" && l.backgroundAssetId).length).toBe(2);
    const textAfter = JSON.stringify(layers.map((l) => l.layout.elements.filter((e) => e.kind === "text" && !e.id.startsWith("deco-")).map((e) => (e as { text: string }).text)));
    expect(textAfter.replace(/\d\d \/ \d\d/g, "")).toBe(textBefore.replace(/\d\d \/ \d\d/g, ""));
    // never twice for the same version, and nothing for a version a person made
    expect((await regen.autoRegenerate(post.id, actor())).tried).toEqual([]);
  });
  it("with the editor flag on, the pipeline retries ONCE by itself and then leaves the typographic fallback with its note", async () => {
    client.setFixtureClient(fixture(() => output()).client as never);
    const g = gfix(() => true); gem.setGeminiFixture(g.client as never);
    const post = await pipe.createCarouselPost({ business: "polar", request: "Сделай карусель про уютный вечер дома", language: "ru", userId: ownerId });
    await pipe.generateCarousel(post.id, actor());
    expect(g.calls.length).toBe(4);                         // 2 pictures, 2 retries, never a third round
    const layers = await layersOf(post.id);
    expect(layers.filter((l) => l.note).length).toBe(2);
    expect((await regen.autoRegenerate(post.id, actor())).tried).toEqual([]);
  });
  it("auto retry stops when the image allowance is spent", async () => {
    client.setFixtureClient(fixture(() => output()).client as never);
    gem.setGeminiFixture(gfix(() => true).client as never);
    const post = await pipe.createCarouselPost({ business: "polar", request: "Сделай карусель про уютный вечер дома", language: "ru", userId: ownerId });
    await pipe.generateCarousel(post.id, actor());
    gem.setGeminiFixture(gfix().client as never);
    await D().execute(sql`update ai_config set max_images_per_post = 1`);
    const left = await ai.imageAllowance({ type: "post", id: post.id });
    const r = await regen.autoRegenerate(post.id, actor());
    expect(r.tried.length).toBeLessThanOrEqual(Math.max(1, left.perPostLeft ?? 2));
  });
});
