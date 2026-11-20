/**
 * П8 «Пост из фото» (`/content/studio?from=upload`): photos uploaded from the phone → pool materials (people «без людей») →
 * the existing carousel pipeline (brand style, fixture model) → a draft on the person's photos → ONE `post.publish` card.
 * Without a key: a draft from the template, no card. Nothing is published.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { SignJWT } from "jose";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";
import { jpeg } from "./pool-helpers";

useTestEnv();
process.env.POOL_UPLOAD_TMP_DIR = mkdtempSync(path.join(tmpdir(), "gp-photo-test-"));
const enq: { name: string; data: Record<string, unknown> }[] = [];
vi.mock("@/lib/queue", () => ({
  Q: { generateCarousel: "generate-carousel", ingestAsset: "ingest-asset", publishPost: "publish-post", crawlCatalog: "crawl-catalog" },
  enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { enq.push({ name, data }); return "job"; }), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }), headers: async () => new Headers() }));

let dbm: typeof import("@/lib/db"), auth: typeof import("@/lib/auth"), client: typeof import("@/lib/ai/client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, viewer: U;

const login = async (u: U) => { cookieValue = await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()); };
const upRoute = () => import("@/app/api/pool/upload/route");
const ppRoute = () => import("@/app/api/content/photo-post/route");
async function upload(buf: Buffer, name: string, business = "polar") {
  const R = await upRoute();
  const s = await (await R.POST(new Request("http://x/api/pool/upload", { method: "POST", body: JSON.stringify({ action: "start", name, size: buf.length, mime: "image/jpeg", business }) }))).json();
  await R.PUT(new Request(`http://x/api/pool/upload?id=${s.uploadId}&offset=0`, { method: "PUT", body: new Uint8Array(buf) }));
  return (await R.POST(new Request("http://x/api/pool/upload", { method: "POST", body: JSON.stringify({ action: "finish", id: s.uploadId }) }))).json() as Promise<{ materialId: string; assetId: string; peopleState: string }>;
}
const propose = async (body: object) => { const r = await (await ppRoute()).POST(new Request("http://x/api/content/photo-post", { method: "POST", body: JSON.stringify(body) })); return { status: r.status, body: await r.json() as Record<string, any> }; };
const statusOf = async (id: string) => (await (await ppRoute()).GET(new Request(`http://x/api/content/photo-post?id=${id}`))).json() as Promise<Record<string, any>>;

const SLIDES = ["Тёплый вечер", "Мягкий свет", "Живые материалы", "Приходите к нам"].map((headline, i) => ({
  role: i === 0 ? "hook" : i === 3 ? "cta" : "benefit", headline, body: "Спокойный текст без цифр", kicker: "", accent: "", cta: i === 3 ? "Записаться" : "",
  visual: "typographic", visualPrompt: "Фон бренда", sourceUrl: "", imageUrl: "", claims: [],
}));
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера. Приходите к нам.", slides: SLIDES });

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline");
});
afterAll(async () => { client.setFixtureClient(null); rmSync(process.env.POOL_UPLOAD_TMP_DIR!, { recursive: true, force: true }); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate posts, post_events, post_versions, assets, material_items, material_source_files, material_usages, approvals, publication_deliveries, brand restart identity cascade`);
  // старый единый ключ Instagram (env) — аккаунт Polar: посты этих тестов polar
  await (await import("@/lib/settings")).setSetting("content.ig_legacy_business", "polar");
  enq.length = 0;
  const pw = await auth.hashPassword("pw-123456");
  [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: pw, role: "owner", job: "owner" }).returning();
  [viewer] = await D().insert(S().users).values({ email: "v@t.l", name: "Гость", passwordHash: pw, role: "viewer", businesses: ["polar"] }).returning();
  client.setFixtureClient(null);
});

describe("[+] → «Пост из фото»", () => {
  it("3 фото → материалы в пуле (без людей) → сборка карусели → черновик на этих фото → одна карточка post.publish", async () => {
    await login(owner);
    const ups = [await upload(await jpeg("#336699", 900, 700), "a.jpg"), await upload(await jpeg("#993366", 900, 700), "b.jpg"), await upload(await jpeg("#669933", 900, 700), "c.jpg")];
    const mats = await D().select().from(S().materialItems);
    expect(mats).toHaveLength(3);
    expect(mats.every((m) => m.peopleState === "none" && m.business === "polar" && m.sourceKind === "web")).toBe(true);

    const f = fixture(() => output()); client.setFixtureClient(f.client as never);
    const r = await propose({ business: "polar", assetIds: ups.map((u) => u.assetId), note: "Новая сессия", language: "ru" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ mode: "ai", used: 3, skipped: 0, instagram: true });
    // the build is queued for the worker, not run inside the request
    expect(enq.filter((e) => e.name === "generate-carousel")).toHaveLength(1);
    expect(enq.find((e) => e.name === "generate-carousel")!.data.postId).toBe(r.body.postId);
    expect((await statusOf(r.body.postId)).state).toBe("building");

    // the worker runs the existing pipeline
    const res = await pipe.generateCarousel(r.body.postId, { kind: "user", id: owner.id });
    expect(res, JSON.stringify(res)).toMatchObject({ mode: "ai", version: 1 });
    expect(f.calls.length).toBe(1);
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, r.body.postId));
    expect(p!.origin).toBe("photo");
    expect(p!.sourceAssetIds).toEqual(ups.map((u) => u.assetId));
    expect(p!.outputAssetIds).toHaveLength(4);
    const [v] = await D().select().from(S().postVersions).where(eq(S().postVersions.postId, p!.id));
    const layers = v!.layers as { backgroundAssetId: string | null; origin: string | null }[];
    expect(layers.slice(0, 3).map((l) => [l.backgroundAssetId, l.origin])).toEqual(ups.map((u) => [u.assetId, "user"]));
    expect(layers[3]).toMatchObject({ backgroundAssetId: null }); // beyond the photos: typographic, no paid picture
    // exactly one pending post.publish for this post
    const aps = await D().select().from(S().approvals).where(eq(S().approvals.entityId, p!.id));
    expect(aps.filter((a) => a.kind === "post.publish" && a.status === "pending")).toHaveLength(1);
    expect(p!.status).toBe("pending_approval");
    const st = await statusOf(p!.id);
    expect(st).toMatchObject({ state: "asked", mode: "ai", instagram: true });
    expect(st.approvalId).toBe(aps[0]!.id);
    // nothing is sent anywhere
    expect((await D().select().from(S().publicationDeliveries))).toHaveLength(0);
    expect(p!.igPermalink).toBeFalsy();
  });

  it("без ИИ-ключа: понятное сообщение, черновик из шаблона на тех же фото, карточки нет", async () => {
    process.env.ANTHROPIC_API_KEY = ""; envm.resetEnvCache();
    await login(owner);
    const ups = [await upload(await jpeg("#336699", 900, 700), "a.jpg"), await upload(await jpeg("#993366", 900, 700), "b.jpg")];
    const r = await propose({ business: "polar", assetIds: ups.map((u) => u.assetId) });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ mode: "template", used: 2 });
    expect(r.body.message).toMatch(/ИИ не подключён/);
    expect(enq.filter((e) => e.name === "generate-carousel")).toHaveLength(0);
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, r.body.postId));
    expect(p!.status).toBe("draft");
    expect(p!.outputAssetIds).toHaveLength(2);
    const [v] = await D().select().from(S().postVersions).where(eq(S().postVersions.postId, p!.id));
    expect(v!.source).toBe("manual");
    expect((v!.layers as { backgroundAssetId: string | null }[]).map((l) => l.backgroundAssetId)).toEqual(ups.map((u) => u.assetId));
    expect(await D().select().from(S().approvals).where(eq(S().approvals.entityId, p!.id))).toHaveLength(0);
    expect(await statusOf(p!.id)).toMatchObject({ state: "draft", mode: "template" });
  });

  it("модель отказала (пауза ИИ) после постановки: вместо задачи человеку — тот же шаблон, карточки нет", async () => {
    await login(owner);
    const up = await upload(await jpeg("#336699", 900, 700), "a.jpg");
    const r = await propose({ business: "polar", assetIds: [up.assetId] });
    expect(r.body.mode).toBe("ai");
    await D().execute(sql`update ai_config set paused = true`);
    (await import("@/lib/settings")).clearSettingsCache();
    const res = await pipe.generateCarousel(r.body.postId, { kind: "user", id: owner.id });
    expect(res.mode).toBe("manual");
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, r.body.postId));
    expect(p!.status).toBe("draft");
    expect(p!.outputAssetIds).toHaveLength(1);
    expect(await D().select().from(S().approvals).where(eq(S().approvals.entityId, p!.id))).toHaveLength(0);
  });

  it("фото на удержании, с «особыми данными» или чужого бизнеса в пост не попадают", async () => {
    await login(owner);
    const ok = await upload(await jpeg("#336699", 900, 700), "ok.jpg");
    const held = await upload(await jpeg("#111111", 900, 700), "hold.jpg");
    const sens = await upload(await jpeg("#222222", 900, 700), "sens.jpg");
    await D().update(S().materialItems).set({ state: "hold" }).where(eq(S().materialItems.id, held.materialId));
    await D().update(S().materialItems).set({ sensitive: true }).where(eq(S().materialItems.id, sens.materialId));
    const f = fixture(() => output()); client.setFixtureClient(f.client as never);
    const r = await propose({ business: "polar", assetIds: [ok.assetId, held.assetId, sens.assetId], language: "ru" });
    expect(r.body).toMatchObject({ used: 1, skipped: 2 });
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, r.body.postId));
    expect(p!.sourceAssetIds).toEqual([ok.assetId]);
    const none = await propose({ business: "polar", assetIds: [held.assetId] });
    expect(none.status).toBe(422);
  });

  it("без права писать контент — 403 и ничего не создаётся", async () => {
    await login(owner);
    const up = await upload(await jpeg("#336699", 900, 700), "a.jpg");
    await login(viewer);
    const r = await propose({ business: "polar", assetIds: [up.assetId] });
    expect([401, 403]).toContain(r.status);
    expect(await D().select().from(S().posts)).toHaveLength(0);
  });
});
