/** Package C: rights and business scope of the editor API (routes called directly with a faked session). */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import { readFileSync } from "node:fs";
import path from "node:path";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
process.env.STORAGE_LOCAL_DIR = "/tmp/w5cc-test-storage";
vi.mock("@/lib/queue", () => ({ Q: { generateCarousel: "generate-carousel", crawlCatalog: "crawl-catalog", publishPost: "publish-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), auth: typeof import("@/lib/auth"), flags: typeof import("@/lib/auth/flags"), blank: typeof import("@/lib/content/editor/blank"), photos: typeof import("@/lib/content/editor/photo-store");
let spy: ReturnType<typeof vi.spyOn>;
let ownerId = "";
const D = () => dbm.db();
const S = () => dbm.schema;
const actor = () => ({ kind: "user" as const, id: ownerId });
const sess = (role: string, businesses: string[], job = "smm") => ({ userId: ownerId, role, name: "T", job, businesses, flags: {}, approveLimitCents: null, features: {} }) as never;
const ctx = <T extends Record<string, string>>(v: T) => ({ params: Promise.resolve(v) });
const req = (url: string, init?: RequestInit) => new Request(`http://x${url}`, init);
const jpeg = () => sharp({ create: { width: 800, height: 600, channels: 3, background: "#a33" } }).jpeg().toBuffer();
const form = (o: Record<string, string | Blob>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) { if (typeof v === "string") f.append(k, v); else f.append(k, v, "f.bin"); } return f; };

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); flags = await import("@/lib/auth/flags"); blank = await import("@/lib/content/editor/blank"); photos = await import("@/lib/content/editor/photo-store");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY;
  await resetAiDb(); await D().execute(sql`truncate brand_photos`);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o!.id;
  await flags.setFeatureFlag("content.editor", true); flags.clearFeatureFlagCache();
  spy = vi.spyOn(auth, "requireSession");
  spy.mockResolvedValue(sess("owner", ["polar", "homestory"], "owner"));
});
afterEach(() => { spy.mockRestore(); });

describe("editor API: flag, rights, business scope", () => {
  it("flag off → 404; viewer → 403; a manager of ONE business cannot open the other's post, photos or fonts", async () => {
    const { postId } = await blank.createBlankCarousel({ business: "homestory", slides: 2, language: "ru", userId: ownerId });
    const post = await import("@/app/api/content/editor/[postId]/route");
    const ok = await post.GET(req(`/api/content/editor/${postId}`), ctx({ postId }));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.slides.length).toBe(2); expect(body.perms.owner).toBe(true);
    expect(body.fonts.bundled.length).toBeGreaterThanOrEqual(10);
    await flags.setFeatureFlag("content.editor", false); flags.clearFeatureFlagCache();
    expect((await post.GET(req(`/api/content/editor/${postId}`), ctx({ postId }))).status).toBe(404);
    await flags.setFeatureFlag("content.editor", true); flags.clearFeatureFlagCache();
    spy.mockResolvedValue(sess("viewer", ["polar", "homestory"]));
    expect((await post.GET(req(`/api/content/editor/${postId}`), ctx({ postId }))).status).toBe(403);
    spy.mockResolvedValue(sess("manager", ["polar"], "manager"));
    expect((await post.GET(req(`/api/content/editor/${postId}`), ctx({ postId }))).status).toBe(403);
    const save = await post.POST(req(`/api/content/editor/${postId}`, { method: "POST", body: JSON.stringify({ action: "rate", slide: 1, sentiment: "good" }) }), ctx({ postId }));
    expect(save.status).toBe(403);
    // photos and fonts of homestory
    spy.mockResolvedValue(sess("owner", ["polar", "homestory"], "owner"));
    const p = await photos.uploadBrandPhoto({ business: "homestory", fileName: "a.jpg", data: await jpeg(), actor: actor() });
    const file = await import("@/app/api/content/editor/photos/[id]/route");
    expect((await file.GET(req(`/api/content/editor/photos/${p.id}`), ctx({ id: p.id }))).status).toBe(200);
    spy.mockResolvedValue(sess("manager", ["polar"], "manager"));
    expect((await file.GET(req(`/api/content/editor/photos/${p.id}`), ctx({ id: p.id }))).status).toBe(404);
    const list = await import("@/app/api/content/editor/photos/route");
    expect((await list.GET(req("/api/content/editor/photos?business=homestory"))).status).toBe(403);
    const fr = await import("@/app/api/content/editor/fonts/route");
    expect((await fr.GET(req("/api/content/editor/fonts?business=homestory"))).status).toBe(403);
    expect((await fr.POST(req("/api/content/editor/fonts", { method: "POST", body: form({ business: "homestory", license: "1", file: new Blob([readFileSync(path.resolve("assets/fonts/free/Lora/Lora_400Regular.ttf"))]) }) }))).status).toBe(403);
  });
  it("the AI toggle on a photo is the OWNER's: a manager or an SMM gets 403; the owner can; the library list shows the state", async () => {
    const p = await photos.uploadBrandPhoto({ business: "polar", fileName: "a.jpg", data: await jpeg(), actor: actor() });
    const route = await import("@/app/api/content/editor/photos/route");
    const patch = (b: object) => route.PATCH(req("/api/content/editor/photos", { method: "PATCH", body: JSON.stringify(b) }));
    for (const s of [sess("manager", ["polar"], "manager"), sess("staff", ["polar"], "smm")]) {
      spy.mockResolvedValue(s);
      expect((await patch({ action: "ai", id: p.id, business: "polar", allowed: true, confirm: true })).status).toBe(403);
      expect((await patch({ action: "people", id: p.id, business: "polar", hasPeople: true })).status).toBe(200);   // anyone who writes content may MARK people
      await photos.setPhotoPeople({ id: p.id, business: "polar", hasPeople: false, actor: actor() });
    }
    spy.mockResolvedValue(sess("owner", ["polar", "homestory"], "owner"));
    expect((await patch({ action: "ai", id: p.id, business: "polar", allowed: true })).status).toBe(422);
    const r = await patch({ action: "ai", id: p.id, business: "polar", allowed: true, confirm: true });
    expect(r.status).toBe(200); expect((await r.json()).photo.aiAllowed).toBe(true);
    const l = await (await route.GET(req("/api/content/editor/photos?business=polar"))).json();
    expect(l.photos[0]).toMatchObject({ id: p.id, aiAllowed: true });
    expect(JSON.stringify(l)).not.toMatch(/att\//);                     // no storage keys leave the server
  });
  it("font upload through the API: broken file → 422 in Russian; too big → 413; no license → 422; good file → 200; another business cannot download it", async () => {
    const route = await import("@/app/api/content/editor/fonts/route");
    const post = (o: Record<string, string | Blob>) => route.POST(req("/api/content/editor/fonts", { method: "POST", body: form(o) }));
    const bad = await post({ business: "polar", license: "1", file: new Blob(["<html>not a font</html>".padEnd(200)]) });
    expect(bad.status).toBe(422); expect((await bad.json()).error).toMatch(/не похож на шрифт/);
    expect((await post({ business: "polar", license: "1", file: new Blob([Buffer.alloc(6 * 1024 * 1024, 1)]) })).status).toBe(413);
    const ttf = readFileSync(path.resolve("assets/fonts/free/Lora/Lora_400Regular.ttf"));
    expect((await post({ business: "polar", file: new Blob([ttf]) })).status).toBe(422);
    const ok = await post({ business: "polar", license: "1", file: new Blob([ttf]) });
    expect(ok.status).toBe(200);
    const { font } = await ok.json();
    const fileRoute = await import("@/app/api/content/editor/fonts/file/route");
    expect((await fileRoute.GET(req(`/api/content/editor/fonts/file?brand=${font.id}&business=polar`))).status).toBe(200);
    expect((await fileRoute.GET(req(`/api/content/editor/fonts/file?brand=${font.id}&business=homestory`))).status).toBe(404);
    spy.mockResolvedValue(sess("manager", ["homestory"], "manager"));
    expect((await fileRoute.GET(req(`/api/content/editor/fonts/file?brand=${font.id}&business=polar`))).status).toBe(403);
    expect((await fileRoute.GET(req(`/api/content/editor/fonts/file?dir=Inter&w=700`))).status).toBe(200);
    expect((await fileRoute.GET(req(`/api/content/editor/fonts/file?dir=..%2F..%2Fetc`))).status).toBe(404);
  });
  it("preview renders a PNG without saving; a layout with a foreign photo is refused; lesson archiving is the owner's", async () => {
    const { postId } = await blank.createBlankCarousel({ business: "polar", slides: 2, language: "ru", userId: ownerId });
    const post = await import("@/app/api/content/editor/[postId]/route");
    const v = await (await post.GET(req(`/api/content/editor/${postId}`), ctx({ postId }))).json();
    const preview = (layout: unknown) => post.POST(req(`/api/content/editor/${postId}`, { method: "POST", body: JSON.stringify({ action: "preview", slide: 1, layout }) }), ctx({ postId }));
    const r = await preview(v.slides[0].layout);
    expect(r.status).toBe(200); expect(r.headers.get("content-type")).toBe("image/png");
    const png = Buffer.from(await r.arrayBuffer()); expect((await sharp(png).metadata()).width).toBe(1080);
    const other = await photos.uploadBrandPhoto({ business: "homestory", fileName: "a.jpg", data: await jpeg(), actor: actor() });
    const { addImage } = await import("@/lib/content/editor/layout-ops");
    expect((await preview(addImage(v.slides[0].layout, { assetId: other.id, naturalWidth: 800, naturalHeight: 600 }).layout)).status).toBe(422);
    expect((await preview({ nonsense: true })).status).toBe(422);
    const vs = await D().execute(sql`select count(*)::int n from post_versions where post_id = ${postId}`);
    expect(Number((vs as unknown as { n: number }[])[0]!.n)).toBe(1);              // a preview never writes
    const lessons = await import("@/app/api/content/editor/lessons/route");
    spy.mockResolvedValue(sess("manager", ["polar"], "manager"));
    const [l] = await D().insert(S().designLessons).values({ business: "polar", rule: "Правило для проверки доступа.", status: "active" }).returning();
    const arch = () => lessons.POST(req("/api/content/editor/lessons", { method: "POST", body: JSON.stringify({ business: "polar", id: l!.id, action: "archive" }) }));
    expect((await arch()).status).toBe(403);
    spy.mockResolvedValue(sess("owner", ["polar", "homestory"], "owner"));
    expect((await arch()).status).toBe(200);
  });
  it("preview is rate limited", async () => {
    const { postId } = await blank.createBlankCarousel({ business: "polar", slides: 1, language: "ru", userId: ownerId });
    const post = await import("@/app/api/content/editor/[postId]/route");
    const v = await (await post.GET(req(`/api/content/editor/${postId}`), ctx({ postId }))).json();
    let last = 200;
    for (let i = 0; i < 45 && last === 200; i++) last = (await post.POST(req(`/api/content/editor/${postId}`, { method: "POST", body: JSON.stringify({ action: "preview", slide: 1, layout: v.slides[0].layout }) }), ctx({ postId }))).status;
    expect(last).toBe(429);
  }, 60_000);
  it("the blank carousel route works for an SMM of that business only", async () => {
    const route = await import("@/app/api/content/editor/blank/route");
    const mk = (business: string) => route.POST(req("/api/content/editor/blank", { method: "POST", body: JSON.stringify({ business, slides: 3 }) }));
    spy.mockResolvedValue(sess("staff", ["polar"], "smm"));
    expect((await mk("polar")).status).toBe(200); expect((await mk("homestory")).status).toBe(403);
    expect((await route.POST(req("/api/content/editor/blank", { method: "POST", body: JSON.stringify({ business: "polar", slides: 99 }) }))).status).toBe(400);
    const n = await D().execute(sql`select count(*)::int n from ai_runs`);
    expect(Number((n as unknown as { n: number }[])[0]!.n)).toBe(0);
  });
});
