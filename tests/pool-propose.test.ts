/**
 * П8 «фото → пост» из бота: тишина 10 минут после последнего файла → пост из этих фото (`proposePostFromPool`) → карточка
 * `post.publish` + `ai_proposals`. Дебаунс, гейт пула (особые данные, дети, удержание), без повтора, правила и уровень функции.
 * Модель — заглушка; ничего не публикуется.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { SignJWT } from "jose";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";
import { jpeg, mkMaterial } from "./pool-helpers";

useTestEnv();
process.env.POOL_UPLOAD_TMP_DIR = mkdtempSync(path.join(tmpdir(), "gp-pool-propose-"));
const enq: { name: string; data: Record<string, unknown> }[] = [];
vi.mock("@/lib/queue", () => ({
  Q: { generateCarousel: "generate-carousel", ingestAsset: "ingest-asset", publishPost: "publish-post", crawlCatalog: "crawl-catalog", aiLoop: "ai-loop" },
  enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { enq.push({ name, data }); return "job"; }), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }), headers: async () => new Headers() }));

let dbm: typeof import("@/lib/db"), auth: typeof import("@/lib/auth"), client: typeof import("@/lib/ai/client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline"), pool: typeof import("@/lib/ai/loop/pool-propose"), prop: typeof import("@/lib/pool/propose"), loop: typeof import("@/lib/ai/loop"), flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U;

const login = async (u: U) => { cookieValue = await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()); };
async function upload(buf: Buffer, name: string) {
  const R = await import("@/app/api/pool/upload/route");
  const s = await (await R.POST(new Request("http://x/api/pool/upload", { method: "POST", body: JSON.stringify({ action: "start", name, size: buf.length, mime: "image/jpeg", business: "polar" }) }))).json();
  await R.PUT(new Request(`http://x/api/pool/upload?id=${s.uploadId}&offset=0`, { method: "PUT", body: new Uint8Array(buf) }));
  return (await R.POST(new Request("http://x/api/pool/upload", { method: "POST", body: JSON.stringify({ action: "finish", id: s.uploadId }) }))).json() as Promise<{ materialId: string; assetId: string }>;
}
/** A bot batch: the last file arrived at `lastAt`. */
async function batch(materialIds: string[], lastAt: Date, over: Partial<typeof import("@/lib/db/schema").materialCollections.$inferInsert> = {}) {
  const [c] = await D().insert(S().materialCollections).values({ kind: "auto_batch", business: "polar", chatId: "42", sourceRef: `tg:42:win:${Math.random()}`, lastItemAt: lastAt, createdAt: lastAt, ...over }).returning();
  for (const [i, id] of materialIds.entries()) await D().insert(S().materialCollectionItems).values({ collectionId: c.id, materialId: id, position: i });
  return c;
}
const collectionOf = async (id: string) => (await D().select().from(S().materialCollections).where(eq(S().materialCollections.id, id)))[0]!;
const proposals = () => D().select().from(S().aiProposals);

const SLIDES = ["Тёплый вечер", "Мягкий свет", "Живые материалы", "Приходите к нам"].map((headline, i) => ({
  role: i === 0 ? "hook" : i === 3 ? "cta" : "benefit", headline, body: "Спокойный текст без цифр", kicker: "", accent: "", cta: i === 3 ? "Записаться" : "",
  visual: "typographic", visualPrompt: "Фон бренда", sourceUrl: "", imageUrl: "", claims: [],
}));
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера. Приходите к нам.", slides: SLIDES });

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); pool = await import("@/lib/ai/loop/pool-propose"); loop = await import("@/lib/ai/loop"); flags = await import("@/lib/auth/flags");
  prop = await import("@/lib/pool/propose"); // registers the handler of the worker job
});
afterAll(async () => { client.setFixtureClient(null); rmSync(process.env.POOL_UPLOAD_TMP_DIR!, { recursive: true, force: true }); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate posts, post_events, post_versions, assets, material_items, material_collections, material_collection_items, material_source_files, material_usages, approvals, ai_proposals, design_lessons, automation_rules, publication_deliveries, notifications, brand restart identity cascade`);
  flags.clearFeatureFlagCache();
  enq.length = 0;
  const pw = await auth.hashPassword("pw-123456");
  [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: pw, role: "owner", job: "owner", active: true }).returning();
  client.setFixtureClient(null);
  await login(owner);
});

describe("pool-propose: тишина 10 минут (дебаунс)", () => {
  it("пачка ждёт 10 минут после ПОСЛЕДНЕГО файла; новый файл сдвигает ожидание; взятая пачка не берётся второй раз", async () => {
    const m = [await mkMaterial({ business: "polar" }), await mkMaterial({ business: "polar" })];
    const t0 = new Date("2026-11-20T10:00:00Z");
    const c = await batch([m[0].id, m[1].id], t0);
    expect(await pool.runPoolPropose(new Date(t0.getTime() + 9 * 60_000))).toMatchObject({ taken: 0 });
    // файл пришёл на 9-й минуте: отсчёт идёт заново
    await D().update(S().materialCollections).set({ lastItemAt: new Date(t0.getTime() + 9 * 60_000) }).where(eq(S().materialCollections.id, c.id));
    expect(await pool.runPoolPropose(new Date(t0.getTime() + 15 * 60_000))).toMatchObject({ taken: 0 });
    const r = await pool.runPoolPropose(new Date(t0.getTime() + 20 * 60_000));
    expect(r.taken).toBe(1);
    expect((await collectionOf(c.id)).proposedAt).not.toBeNull();
    expect(await pool.runPoolPropose(new Date(t0.getTime() + 40 * 60_000))).toMatchObject({ taken: 0 });
  });

  it("3 фото в бот → после тишины пост и карточка: ai_proposals ↔ post.publish, Telegram-уведомление владельцу, ничего не опубликовано", async () => {
    const ups = [await upload(await jpeg("#336699", 900, 700), "a.jpg"), await upload(await jpeg("#993366", 900, 700), "b.jpg"), await upload(await jpeg("#669933", 900, 700), "c.jpg")];
    const t0 = new Date("2026-11-20T10:00:00Z");
    const c = await batch(ups.map((u) => u.materialId), t0, { note: "Новая сессия" });
    const f = fixture(() => output()); client.setFixtureClient(f.client as never);

    const run = await pool.runPoolPropose(new Date(t0.getTime() + 11 * 60_000));
    expect(run).toMatchObject({ taken: 1, done: 1 });
    const col = await collectionOf(c.id);
    expect(col.postId).toBeTruthy();
    expect(col.proposalId).toBeTruthy();
    // сборка поставлена воркеру, а не выполняется в задаче
    expect(enq.filter((e) => e.name === "generate-carousel")).toHaveLength(1);

    const [pr] = await proposals();
    expect(pr).toMatchObject({ id: col.proposalId, fn: "post.publish", agentKey: "carousel_composer", business: "polar", status: "pending", subjectType: "post", subjectId: col.postId, dedupeKey: `pool:${c.id}` });
    expect(pr.skillVersions).toHaveProperty("carousel-assembly");
    expect(pr.skillVersions).toHaveProperty("caption-hashtags");
    expect(JSON.stringify(pr.facts)).not.toMatch(/Новая сессия/); // текст человека в факты не идёт
    expect(pr.approvalId).toBeNull(); // карточка появится, когда черновик собран

    // воркер собирает карусель (carousel_composer: скиллы и правила владельца в запросе)
    const [fresh] = await D().select().from(S().posts).where(eq(S().posts.id, col.postId!));
    expect(fresh!.language).toBe("lv"); // язык по умолчанию бренда: бот его не спрашивает
    await D().update(S().posts).set({ language: "ru" }).where(eq(S().posts.id, col.postId!)); // фикстура пишет по-русски
    const res = await pipe.generateCarousel(col.postId!, { kind: "system" });
    expect(res, JSON.stringify(res)).toMatchObject({ mode: "ai", version: 1 });
    expect(f.calls).toHaveLength(1);
    expect(JSON.stringify(f.calls[0].params.system)).toContain("Методика");
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, col.postId!));
    expect(p!.origin).toBe("photo");
    expect(p!.sourceAssetIds).toEqual(ups.map((u) => u.assetId));
    const aps = await D().select().from(S().approvals).where(eq(S().approvals.entityId, p!.id));
    expect(aps.filter((a) => a.kind === "post.publish" && a.status === "pending")).toHaveLength(1);
    const [after] = await proposals();
    expect(after.approvalId).toBe(aps[0]!.id);
    expect(after.status).toBe("pending");
    const notes = await D().select().from(S().notifications).where(eq(S().notifications.entityId, aps[0]!.id));
    expect(notes.map((n) => n.userId)).toEqual([owner.id]);
    expect(await D().select().from(S().publicationDeliveries)).toHaveLength(0);
  });
});

describe("pool-propose: правила владельца", () => {
  it("урок владельца (lessonsFor) идёт в сборку каруселей и записан в предложении; промпт не содержит текст клиентов", async () => {
    const lesson = await loop.createLesson({ business: "polar", area: "caption", rule: "Подписи без эмодзи", kind: "preference", agentKeys: ["carousel_composer"], ownerDirect: true });
    const up = await upload(await jpeg("#336699", 900, 700), "a.jpg");
    const f = fixture(() => output()); client.setFixtureClient(f.client as never);
    const r = await prop.proposePostFromPool((await batch([up.materialId], new Date())).id);
    const [pr] = await proposals();
    expect(pr.rulesApplied).toContain(lesson.id);
    await D().update(S().posts).set({ language: "ru" }).where(eq(S().posts.id, r.postId!));
    await pipe.generateCarousel(r.postId!, { kind: "system" });
    const prompt = JSON.stringify(f.calls[0].params);
    expect(prompt).toContain("Подписи без эмодзи");
    expect(prompt).toContain("owner_rules");
  });
});

describe("pool-propose: гейт пула", () => {
  it("берёт только живые фото: особые данные, возможные дети, удержание, корзина и недогруженные не попадают в пост", async () => {
    const ok = await mkMaterial({ business: "polar", state: "ready" });
    const bad = [
      await mkMaterial({ business: "polar", sensitive: true }), await mkMaterial({ business: "polar", minorsPossible: true }), await mkMaterial({ business: "polar", state: "hold" }),
      await mkMaterial({ business: "polar", state: "trashed" }), await mkMaterial({ business: "polar", ingestState: "fetching" }), await mkMaterial({ business: "polar", kind: "voice" }),
    ];
    const g = await prop.poolPhotosOf((await batch([ok.id, ...bad.map((b) => b.id)], new Date())).id);
    expect(g.assetIds).toEqual([ok.assetId]);
    expect(g.skipped).toBe(5);
  });

  it("в пачке нет подходящих фото: поста и предложения нет, пачка отмечена и второй раз не берётся", async () => {
    const m = await mkMaterial({ business: "polar", sensitive: true });
    const t0 = new Date("2026-11-20T10:00:00Z");
    const c = await batch([m.id], t0);
    const r = await pool.runPoolPropose(new Date(t0.getTime() + 11 * 60_000));
    expect(r).toMatchObject({ taken: 1 });
    expect(await D().select().from(S().posts)).toHaveLength(0);
    expect(await proposals()).toHaveLength(0);
    expect(await prop.proposePostFromPool(c.id)).toMatchObject({ postId: null, skipped: "Нет подходящих фото" });
  });

  it("не ясно, чьи фото (нет бизнеса и ответа в боте): не угадываем, поста нет", async () => {
    const m = await mkMaterial({ business: null });
    const c = await batch([m.id], new Date(), { business: null });
    expect(await prop.proposePostFromPool(c.id)).toMatchObject({ postId: null, proposalId: null });
    expect(await D().select().from(S().posts)).toHaveLength(0);
  });
});

describe("pool-propose: без повтора, правила, уровень", () => {
  it("повторный вызов для той же пачки не делает второй пост и второе предложение", async () => {
    const up = await upload(await jpeg("#336699", 900, 700), "a.jpg");
    const c = await batch([up.materialId], new Date("2026-11-20T10:00:00Z"));
    const first = await prop.proposePostFromPool(c.id);
    expect(first.postId).toBeTruthy();
    await D().update(S().materialCollections).set({ postId: null, proposalId: null }).where(eq(S().materialCollections.id, c.id)); // даже если отметка потерялась
    const again = await prop.proposePostFromPool(c.id);
    expect(again).toMatchObject({ postId: first.postId, skipped: "Эту пачку уже предлагали" });
    expect(await D().select().from(S().posts)).toHaveLength(1);
    expect(await proposals()).toHaveLength(1);
  });

  it("функция выключена (уровень 0): предложение записано как отменённое, поста нет", async () => {
    await loop.setFnLevel("post.publish", "polar", 0, owner.id);
    const m = await mkMaterial({ business: "polar" });
    const c = await batch([m.id], new Date());
    const r = await prop.proposePostFromPool(c.id);
    expect(r.postId).toBeNull();
    expect(r.proposalId).toBeTruthy();
    expect((await proposals())[0]).toMatchObject({ status: "cancelled" });
    expect(await D().select().from(S().posts)).toHaveLength(0);
  });

  it("тень (уровень 1): предложение записано, владелец карточки не видит, поста нет", async () => {
    await loop.setFnLevel("post.publish", "polar", 1, owner.id);
    const m = await mkMaterial({ business: "polar" });
    const r = await prop.proposePostFromPool((await batch([m.id], new Date())).id);
    expect(r.postId).toBeNull();
    expect((await proposals())[0]).toMatchObject({ status: "shadow", approvalId: null });
    expect(await D().select().from(S().approvals)).toHaveLength(0);
  });

  it("контур выключен (ai.loop): пост собирается как «Пост из фото», запись предложения не пишется", async () => {
    await flags.setFeatureFlag("ai.loop", false);
    const up = await upload(await jpeg("#336699", 900, 700), "a.jpg");
    const r = await prop.proposePostFromPool((await batch([up.materialId], new Date())).id);
    expect(r.postId).toBeTruthy();
    expect(r.proposalId).toBeNull();
    expect(await proposals()).toHaveLength(0);
  });
});
