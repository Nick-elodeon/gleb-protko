/**
 * «Видео» → «Выложить»: сервер окна публикации. Настоящая база; очередь заменена шпионом (ничего не публикуется и не рендерится).
 * Что проверяется: честные сети (подключённые отмечаются, неподключённые нет), право решать, ближайший слот, пост из готового
 * ролика один на ролик, состояние подготовки, права маршрута.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const queued: Array<{ name: string; data: unknown }> = [];
vi.mock("@/lib/queue", async (orig) => ({ ...(await orig<typeof import("@/lib/queue")>()), enqueue: vi.fn(async (name: string, data: unknown) => { queued.push({ name, data }); return "job"; }) }));
const who = { current: null as import("@/lib/auth").Session | null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => { if (!who.current) throw new Error("no session"); return who.current; } }));

type Session = import("@/lib/auth").Session;
let dbm: typeof import("@/lib/db");
let assets: typeof import("@/lib/assets");
let vp: typeof import("@/lib/video-editor/video-publish");
let flags: typeof import("@/lib/auth/flags");
const OWNER = "00000000-0000-4000-8000-0000000000e1";
const MANAGER = "00000000-0000-4000-8000-0000000000e2";
const owner = (): Session => ({ userId: OWNER, role: "owner", name: "Глеб", job: "owner" as Session["job"], businesses: ["polar", "homestory"], flags: { finance: false, health: false, export: false, approve: false }, approveLimitCents: null, features: {} });
const manager = (approve: boolean): Session => ({ ...owner(), userId: MANAGER, role: "manager", job: "smm" as Session["job"], businesses: ["polar"], flags: { finance: false, health: false, export: false, approve } });
const DIR = "/tmp/video-publish-test-src";
let SRC = "";
const get = (q: string) => new Request(`https://polar.example.com/api/video/publish?${q}`);
const post = (b: unknown) => new Request("https://polar.example.com/api/video/publish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
async function video(business: "polar" | "homestory" = "polar") {
  return assets.ingestBuffer({ buf: readFileSync(SRC), mime: "video/mp4", name: `r-${Math.random()}.mp4`, source: "web", userId: OWNER, business });
}

beforeAll(async () => {
  mkdirSync(DIR, { recursive: true });
  SRC = `${DIR}/src.mp4`;
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-t", "2", "-i", "color=c=0x101830:s=180x320:r=10", "-f", "lavfi", "-t", "2", "-i", "sine=f=220:r=16000", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", SRC]);
  dbm = await import("@/lib/db"); assets = await import("@/lib/assets"); vp = await import("@/lib/video-editor/video-publish"); flags = await import("@/lib/auth/flags");
}, 120_000);
afterAll(async () => { await dbm?.closeDb(); rmSync(DIR, { recursive: true, force: true }); });
beforeEach(async () => {
  await resetDb(); queued.length = 0; who.current = owner();
  await dbm.db().insert(dbm.schema.users).values([{ id: OWNER, email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }, { id: MANAGER, email: "m@t.l", name: "Мария", passwordHash: "x", role: "manager", job: "smm" }] as never);
  await flags.setFeatureFlag("content.video", true);
});

describe("окно «Выложить»: что можно выбрать", () => {
  it("ничего не подключено: обе сети честно «не подключена», отмечать нечего; владелец решает сам; слот есть", async () => {
    const i = await vp.publishInfo(owner(), "polar");
    expect(i.networks.map((n) => [n.id, n.connected])).toEqual([["instagram", false], ["facebook", false]]);
    expect(vp.defaultPlatforms(i.networks)).toEqual([]);
    expect(i.canDecide).toBe(true);
    expect(i.slot ?? i.slotNote).toBeTruthy();
    expect(i.minLeadMin).toBe(10);
  });
  it("руководитель без права одобрять не решает сам: окно скажет, что ролик уйдёт в «Решения»; с правом — решает только чужое, не своё", async () => {
    expect((await vp.publishInfo(manager(false), "polar")).canDecide).toBe(false);
    // a manager with the right still never approves his OWN request
    expect((await vp.publishInfo(manager(true), "polar")).canDecide).toBe(false);
  });
  it("чужой бизнес закрыт", async () => {
    await expect(vp.publishInfo(manager(false), "homestory")).rejects.toMatchObject({ status: 403 });
  });
});

describe("пост из готового ролика", () => {
  it("создаёт Reels-пост с этим видео и подписью и запускает подготовку; повторное нажатие даёт тот же пост", async () => {
    const a = await video();
    const first = await vp.startPublish(owner(), { business: "polar", assetId: a.id, caption: "Привет, лёд! #polar" });
    expect(first.reused).toBe(false);
    const [p] = await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, first.postId));
    expect(p).toMatchObject({ format: "reel", business: "polar", caption: "Привет, лёд! #polar", status: "generating" });
    expect(p.sourceAssetIds).toEqual([a.id]);
    expect(p.videoOptions).toMatchObject({ removeSilence: false, captions: false, endCard: false });
    expect(queued.filter((q) => q.name.includes("render"))).toHaveLength(1);
    const again = await vp.startPublish(owner(), { business: "polar", assetId: a.id, caption: "Новая подпись" });
    expect(again).toEqual({ postId: first.postId, reused: true });
    const [p2] = await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, first.postId));
    expect(p2.caption).toBe("Новая подпись");
    expect(queued.filter((q) => q.name.includes("render"))).toHaveLength(1);
  });
  it("состояние: пока готовится — не «готово»; когда подготовка закончилась — готово к решению; ошибка называется", async () => {
    const a = await video();
    const { postId } = await vp.startPublish(owner(), { business: "polar", assetId: a.id, caption: "" });
    expect(await vp.publishState(owner(), postId)).toMatchObject({ ready: false, error: null, status: "generating" });
    await dbm.db().update(dbm.schema.posts).set({ outputAssetIds: [a.id], status: "ready" }).where(eq(dbm.schema.posts.id, postId));
    expect(await vp.publishState(owner(), postId)).toMatchObject({ ready: true, status: "ready" });
    await dbm.db().update(dbm.schema.posts).set({ status: "failed", error: "ffmpeg упал" }).where(eq(dbm.schema.posts.id, postId));
    expect(await vp.publishState(owner(), postId)).toMatchObject({ ready: false, error: "ffmpeg упал" });
  });
  it("не видео — отказ; чужой бизнес — отказ", async () => {
    await expect(vp.startPublish(owner(), { business: "polar", assetId: "00000000-0000-4000-8000-00000000ffff", caption: "" })).rejects.toMatchObject({ status: 404 });
    const a = await video();
    await expect(vp.startPublish(manager(false), { business: "homestory", assetId: a.id, caption: "" })).rejects.toMatchObject({ status: 403 });
  });
});

describe("маршрут /api/video/publish", () => {
  it("GET info и POST работают, post-статус читается; без флага «Видео» — 404", async () => {
    const route = await import("@/app/api/video/publish/route");
    const info = await (await route.GET(get("what=info&business=polar"))).json();
    expect(info.networks).toHaveLength(2);
    expect(info.canDecide).toBe(true);
    const a = await video();
    const made = await route.POST(post({ business: "polar", assetId: a.id, caption: "x" }));
    expect(made.status).toBe(200);
    const { postId } = await made.json();
    expect(await (await route.GET(get(`what=post&id=${postId}`))).json()).toMatchObject({ postId, ready: false });
    await flags.setFeatureFlag("content.video", false);
    expect((await route.GET(get("what=info&business=polar"))).status).toBe(404);
  });
  it("подпись: без помощника честно пустая с причиной, а не выдумка", async () => {
    const route = await import("@/app/api/video/publish/route");
    const a = await video();
    const c = await (await route.GET(get(`what=caption&business=polar&sourceAssetId=${a.id}`))).json();
    expect(c.caption).toBe("");
    expect(["no_ai", "no_speech", "failed"]).toContain(c.why);
  });
  it("постороннему без права писать контент — 403", async () => {
    const route = await import("@/app/api/video/publish/route");
    who.current = { ...manager(false), role: "viewer", businesses: [] };
    expect((await route.GET(get("what=info&business=polar"))).status).toBe(403);
  });
});
