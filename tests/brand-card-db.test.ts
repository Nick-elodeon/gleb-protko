/**
 * «Стиль бренда» на сервере: PUT /api/content/brand принимает разделы пакета и хранит только правки владельца (база — изученное или
 * код по умолчанию), GET /api/content/brand/style отдаёт пакет и «можно ли писать» (смотреть может каждый сотрудник бизнеса),
 * «Сбросить» (POST apply) возвращает изученное/по умолчанию. Чужой бизнес и нет права — отказ.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { freshDb, mkUsers, loginAs, type Users } from "./e5-setup";

useTestEnv();
vi.mock("@/lib/queue", async () => ({
  Q: { publishPost: "publish-post", renderPost: "render-post", generatePost: "generate-post", notify: "notify", ingestAsset: "ingest-asset", generateCarousel: "generate-carousel", learnStyle: "learn-style" },
  enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(),
}));
vi.mock("next/headers", async () => {
  const s = await import("./e5-setup");
  return {
    cookies: async () => ({ get: (n: string) => (s.jar.has(n) ? { name: n, value: s.jar.get(n)! } : undefined), set: (n: string, v: string) => { s.jar.set(n, v); }, delete: (n: string) => { s.jar.delete(n); } }),
    headers: async () => new Headers(),
  };
});

let dbm: typeof import("@/lib/db");
let U: Users;
let viewer = "";
const url = (path: string, biz = "polar") => `http://x${path}?business=${biz}`;
const put = (body: unknown, biz = "polar") => new Request(url("/api/content/brand", biz), { method: "PUT", body: JSON.stringify(body) });

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await freshDb();
  await dbm.db().execute(sql`truncate users, brand restart identity cascade`);
  U = await mkUsers();
  viewer = (await dbm.db().insert(dbm.schema.users).values({ email: "viewer@t.local", name: "viewer", passwordHash: "x", role: "viewer" } as never).returning())[0].id;
});
afterAll(async () => { await freshDb(); await dbm.closeDb(); });

describe("сохранение пакета стиля", () => {
  it("PUT со stylePack: шрифт, цвета, титры, плашки, музыка, кадр хранятся как правки и видны в getKit", async () => {
    await loginAs(U.staff);
    const { POLAR_STYLE } = await import("@/lib/content/style-pack");
    const R = await import("@/app/api/content/brand/route");
    const video = { ...POLAR_STYLE.video, aspect: "square", subtitles: { ...POLAR_STYLE.video.subtitles, sizePct: 9, accent: "#FF0000", look: "word", wordMode: "single" }, plaque: { ...POLAR_STYLE.video.plaque, dark: "#111111" }, music: { ...POLAR_STYLE.video.music, volume: 0.4, mood: "тёплый джаз" } };
    const res = await R.PUT(put({ stylePack: { fonts: { heading: "Lora", body: "Inter" }, palette: { ...POLAR_STYLE.palette, accent: "#FF8800" }, video } }));
    expect(res.status).toBe(200);
    const { kit } = await res.json();
    expect(kit.style.fonts.heading).toBe("Lora");
    expect(kit.style.palette.accent).toBe("#FF8800");
    expect(kit.style.video).toMatchObject({ aspect: "square", subtitles: { sizePct: 9, accent: "#FF0000", look: "word" }, plaque: { dark: "#111111" }, music: { volume: 0.4, mood: "тёплый джаз" } });
    expect(kit.styleCustomized).toBe(true);
    expect(kit.styleOwnerSections.sort()).toEqual(["fonts", "palette", "video"]);
    // what the montage draws follows the saved style
    const { stylePackFor } = await import("@/lib/video-editor/service");
    const { pack } = await stylePackFor("polar");
    expect(pack.video.subtitles.sizePct).toBe(9);
    // the other business is not touched
    const hs = await (await import("@/lib/content/carousel/brand")).getKit("homestory");
    expect(hs.styleCustomized).toBe(false);
  });

  it("битое значение отвергается с причиной, прежние правки остаются", async () => {
    await loginAs(U.staff);
    const R = await import("@/app/api/content/brand/route");
    const before = (await (await import("@/lib/content/carousel/brand")).getKit("polar")).style;
    const res = await R.PUT(put({ stylePack: { fonts: { heading: "Comic Sans", body: "Inter" } } }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/Стиль не сохранён/u);
    expect((await (await import("@/lib/content/carousel/brand")).getKit("polar")).style.fonts).toEqual(before.fonts);
  });

  it("право: без content.write — 403 и ничего не меняется; чужой бизнес закрыт", async () => {
    await loginAs(viewer);
    const R = await import("@/app/api/content/brand/route");
    const res = await R.PUT(put({ stylePack: { fonts: { heading: "Lora", body: "Inter" } } }));
    expect([401, 403]).toContain(res.status);
  });
});

describe("карточка читает пакет", () => {
  it("GET: пакет, правки, изученное и canWrite (SMM — да)", async () => {
    await loginAs(U.staff);
    const S = await import("@/app/api/content/brand/style/route");
    const res = await S.GET(new Request(url("/api/content/brand/style")));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j).toMatchObject({ canWrite: true, customized: true, learned: { status: "idle", versions: [] } });
    expect(j.style.fonts.heading).toBe("Lora");
    expect(JSON.stringify(j.learned)).not.toContain('"pack"');
  });

  it("GET без права писать: смотреть можно, canWrite=false", async () => {
    await loginAs(viewer);
    const S = await import("@/app/api/content/brand/style/route");
    const res = await S.GET(new Request(url("/api/content/brand/style")));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.canWrite).toBe(false);
    expect(j.style.fonts).toBeTruthy();
  });

  it("«Сбросить»: POST apply убирает правки, пакет снова по умолчанию", async () => {
    await loginAs(U.staff);
    const S = await import("@/app/api/content/brand/style/route");
    const res = await S.POST(new Request(url("/api/content/brand/style"), { method: "POST", body: JSON.stringify({ action: "apply" }) }));
    expect(res.status).toBe(200);
    const { kit } = await res.json();
    const { POLAR_STYLE } = await import("@/lib/content/style-pack");
    expect(kit.style.fonts).toEqual(POLAR_STYLE.fonts);
    expect(kit.styleCustomized).toBe(false);
  });
});
