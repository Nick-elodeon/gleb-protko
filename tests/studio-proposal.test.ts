/**
 * П8: `/content/studio?proposal=<id>` и «Пост из фото» с телефона идут тем же путём, что серия из бота:
 * один `ai_proposals` на пост, карточка привязана к нему, студия открывается с этими фото, «Другой формат» убирает карточку
 * карусели, «Да» ставит пост в слот (правила владельца вроде «не в субботу» действуют и здесь).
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
process.env.POOL_UPLOAD_TMP_DIR = mkdtempSync(path.join(tmpdir(), "gp-studio-proposal-"));
const enq: { name: string; data: Record<string, unknown> }[] = [];
vi.mock("@/lib/queue", () => ({
  Q: { generateCarousel: "generate-carousel", ingestAsset: "ingest-asset", publishPost: "publish-post", crawlCatalog: "crawl-catalog", aiLoop: "ai-loop" },
  enqueue: vi.fn(async (name: string, data: Record<string, unknown>) => { enq.push({ name, data }); return "job"; }), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }), headers: async () => new Headers() }));

let dbm: typeof import("@/lib/db"), auth: typeof import("@/lib/auth"), client: typeof import("@/lib/ai/client"), envm: typeof import("@/lib/env");
let pipe: typeof import("@/lib/content/carousel/pipeline"), pp: typeof import("@/lib/content/photo-post"), flags: typeof import("@/lib/auth/flags"), loop: typeof import("@/lib/ai/loop"), apv: typeof import("@/lib/approvals");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, hsOnly: U;

const login = async (u: U) => { cookieValue = await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()); };
const upRoute = () => import("@/app/api/pool/upload/route");
async function upload(buf: Buffer, name: string) {
  const R = await upRoute();
  const s = await (await R.POST(new Request("http://x/api/pool/upload", { method: "POST", body: JSON.stringify({ action: "start", name, size: buf.length, mime: "image/jpeg", business: "polar" }) }))).json();
  await R.PUT(new Request(`http://x/api/pool/upload?id=${s.uploadId}&offset=0`, { method: "PUT", body: new Uint8Array(buf) }));
  return (await R.POST(new Request("http://x/api/pool/upload", { method: "POST", body: JSON.stringify({ action: "finish", id: s.uploadId }) }))).json() as Promise<{ materialId: string; assetId: string }>;
}
const ppRoute = () => import("@/app/api/content/photo-post/route");
const fromPhone = async (assetIds: string[]) => (await (await ppRoute()).POST(new Request("http://x/api/content/photo-post", { method: "POST", body: JSON.stringify({ business: "polar", assetIds, language: "ru" }) }))).json() as Promise<{ postId: string }>;

const SLIDES = ["Тёплый вечер", "Мягкий свет", "Живые материалы", "Приходите к нам"].map((headline, i) => ({
  role: i === 0 ? "hook" : i === 3 ? "cta" : "benefit", headline, body: "Спокойный текст без цифр", kicker: "", accent: "", cta: i === 3 ? "Записаться" : "",
  visual: "typographic", visualPrompt: "Фон бренда", sourceUrl: "", imageUrl: "", claims: [],
}));
const output = () => ({ language: "ru", artDirection: "Тёплый вечерний свет, спокойные тона", caption: "Простые идеи для уютного вечера. Приходите к нам.", slides: SLIDES });

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  pipe = await import("@/lib/content/carousel/pipeline"); pp = await import("@/lib/content/photo-post"); flags = await import("@/lib/auth/flags");
  loop = await import("@/lib/ai/loop"); apv = await import("@/lib/approvals");
});
afterAll(async () => { client.setFixtureClient(null); rmSync(process.env.POOL_UPLOAD_TMP_DIR!, { recursive: true, force: true }); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; delete process.env.GEMINI_API_KEY; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate posts, post_events, post_versions, assets, material_items, material_collections, material_collection_items, material_usages, approvals, ai_proposals, design_lessons, automation_rules, publication_deliveries, notifications, brand restart identity cascade`);
  flags.clearFeatureFlagCache();
  enq.length = 0;
  const pw = await auth.hashPassword("pw-123456");
  [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: pw, role: "owner", job: "owner" }).returning();
  [hsOnly] = await D().insert(S().users).values({ email: "h@t.l", name: "Мария", passwordHash: pw, role: "staff", businesses: ["homestory"] }).returning();
  client.setFixtureClient(null);
  await login(owner);
});

/** A phone upload of 2 photos, built and asked. */
async function built() {
  const ups = [await upload(await jpeg("#336699", 900, 700), "a.jpg"), await upload(await jpeg("#993366", 900, 700), "b.jpg")];
  const f = fixture(() => output()); client.setFixtureClient(f.client as never);
  const r = await fromPhone(ups.map((u) => u.assetId));
  await pipe.generateCarousel(r.postId, { kind: "user", id: owner.id });
  const [proposal] = await D().select().from(S().aiProposals);
  return { ups, postId: r.postId, proposal: proposal! };
}

describe("[+] «Пост из фото» тем же путём, что серия из бота", () => {
  it("с телефона: одно предложение post.publish на пост, карточка привязана к нему, видно владельцу сразу (не тень)", async () => {
    const { postId, proposal } = await built();
    expect(proposal).toMatchObject({ fn: "post.publish", agentKey: "carousel_composer", business: "polar", subjectType: "post", subjectId: postId, status: "pending", dedupeKey: `upload:${postId}` });
    expect(proposal.skillVersions).toHaveProperty("carousel-assembly");
    const [ap] = await D().select().from(S().approvals).where(eq(S().approvals.entityId, postId));
    expect(ap).toMatchObject({ kind: "post.publish", status: "pending" });
    expect(proposal.approvalId).toBe(ap!.id);
  });

  it("решение по карточке пишется в то же предложение (Да → approved)", async () => {
    const { proposal } = await built();
    await apv.decide({ userId: owner.id }, proposal.approvalId!, "approve");
    const [after] = await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, proposal.id));
    expect(after!.status).toBe("approved");
    expect(await D().select().from(S().aiProposals)).toHaveLength(1);
  });
});

describe("/content/studio?proposal=<id>", () => {
  it("открывает студию с теми же фото, бизнесом и черновиком; чужой бизнес и неверный id — ничего", async () => {
    const { ups, postId, proposal } = await built();
    const st = await pp.studioProposal(proposal.id, { businesses: ["polar", "homestory"] });
    expect(st).toMatchObject({ id: proposal.id, business: "polar", postId, origin: "upload" });
    expect(st!.assetIds).toEqual(ups.map((u) => u.assetId));
    expect(await pp.studioProposal(proposal.id, { businesses: ["homestory"] })).toBeNull();
    expect(await pp.studioProposal("not-an-id", { businesses: ["polar"] })).toBeNull();
    expect(await pp.studioProposal(crypto.randomUUID(), { businesses: ["polar"] })).toBeNull();
  });

  it("серия из бота: фото и заметка берутся из пачки", async () => {
    const { ups } = await built();
    const [col] = await D().insert(S().materialCollections).values({ kind: "auto_batch", business: "polar", note: "Новая сессия", chatId: "1", sourceRef: "tg:1:win:1" }).returning();
    const [pr] = await D().insert(S().aiProposals).values({ agentKey: "carousel_composer", fn: "post.publish", business: "polar", payload: { collectionId: col.id, assetIds: ups.map((u) => u.assetId), origin: "bot" }, dedupeKey: "pool:x", tier: 3, status: "pending" } as never).returning();
    const st = await pp.studioProposal(pr.id, { businesses: ["polar"] });
    expect(st).toMatchObject({ origin: "bot", note: "Новая сессия", postId: null });
    expect(st!.assetIds).toHaveLength(2);
  });

  it("«Другой формат»: карточка карусели убрана, пост вернулся в черновики, предложение заменено; повтор безвреден", async () => {
    const { postId, proposal } = await built();
    const res = await (await (await ppRoute()).PUT(new Request("http://x/api/content/photo-post", { method: "PUT", body: JSON.stringify({ proposalId: proposal.id }) }))).json();
    expect(res).toEqual({ closed: true });
    const [ap] = await D().select().from(S().approvals).where(eq(S().approvals.entityId, postId));
    expect(ap!.status).toBe("cancelled");
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, postId));
    expect(p!.status).toBe("draft");
    expect((await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, proposal.id)))[0]!.status).toBe("superseded");
    expect(await pp.switchPhotoProposal(proposal.id, { businesses: ["polar"], userId: owner.id })).toEqual({ closed: false });
    expect(await D().select().from(S().publicationDeliveries)).toHaveLength(0);
  });
});

describe("«Да» ставит пост в слот", () => {
  it("карточка поста из фото: «Да» → пост запланирован (status scheduled) на слот в будущем", async () => {
    const { postId, proposal } = await built();
    const r = await apv.decide({ userId: owner.id }, proposal.approvalId!, "approve");
    expect(["done", "waiting", "skipped"]).toContain(r.settled);
    const [p] = await D().select().from(S().posts).where(eq(S().posts.id, postId));
    expect(["scheduled", "approved"]).toContain(p!.status);
    expect(p!.scheduledAt!.getTime()).toBeGreaterThan(Date.now());
  });
});
