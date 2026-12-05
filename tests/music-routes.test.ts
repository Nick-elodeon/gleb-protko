/**
 * Routes of the two features: the private music file (session, business, Range, no-store), the post's Meta sound (PATCH without
 * a re-render, Reels only) and the Meta catalog route (token stays on the server, permission error → readable text + code).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async (min?: string) => {
  const a = await orig<typeof import("@/lib/auth")>();
  const s = box.s as { role: string } | null;
  if (!s) throw new a.HttpError(401, "Нужно войти");
  const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
  if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
  return s;
} }));

let dbm: typeof import("@/lib/db");
let lib: typeof import("@/lib/video-editor/music-library");
let ig: typeof import("@/lib/instagram");
let conns: typeof import("@/lib/content/publish/connections");
let owner: Awaited<ReturnType<typeof import("@/lib/auth").sessionFromUser>>, homeMgr: typeof owner;
let trackId = "";
const mp3 = Buffer.concat([Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00"), Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251))]);
const req = (url: string, init?: RequestInit) => new Request(`https://panel.test${url}`, init);
const ctx = (p: Record<string, string>) => ({ params: Promise.resolve(p) }) as never;

async function mkUser(email: string, role: string, job: string, businesses: string[]) {
  const auth = await import("@/lib/auth");
  const [u] = await dbm.db().insert(dbm.schema.users).values({ email, name: email.split("@")[0], role, job, passwordHash: "x", businesses } as never).returning();
  return auth.sessionFromUser(u as never);
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  const flags = await import("@/lib/auth/flags");
  (globalThis as { __gpFeatures?: unknown }).__gpFeatures = { at: Date.now() + 1e12, value: Object.fromEntries(Object.keys(flags.FEATURE_DEFAULTS).map((k) => [k, true])) };
  lib = await import("@/lib/video-editor/music-library");
  ig = await import("@/lib/instagram");
  conns = await import("@/lib/content/publish/connections");
  owner = await mkUser("gleb@t.l", "owner", "owner", ["polar", "homestory"]);
  homeMgr = await mkUser("hs@t.l", "manager", "manager", ["homestory"]);
  trackId = (await lib.uploadTrack(owner, { business: "polar", fileName: "a.mp3", data: mp3 })).id;
}, 120_000);
afterAll(async () => { ig.setFetch((...a) => fetch(...a)); await dbm.closeDb(); });

describe("GET /api/video/music/[id]/file", () => {
  it("serves the bytes privately, with Range, to the business; 401 without a session, 404 to the other business", async () => {
    const { GET } = await import("@/app/api/video/music/[id]/file/route");
    box.s = null;
    expect((await GET(req(`/api/video/music/${trackId}/file`), ctx({ id: trackId }))).status).toBe(401);
    box.s = homeMgr;
    expect((await GET(req(`/api/video/music/${trackId}/file`), ctx({ id: trackId }))).status).toBe(404);
    box.s = owner;
    const r = await GET(req(`/api/video/music/${trackId}/file`), ctx({ id: trackId }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("audio/mpeg");
    expect(r.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await r.arrayBuffer()).equals(mp3)).toBe(true);
    const part = await GET(req(`/api/video/music/${trackId}/file`, { headers: { range: "bytes=0-9" } }), ctx({ id: trackId }));
    expect(part.status).toBe(206);
    expect((await part.arrayBuffer()).byteLength).toBe(10);
    expect((await GET(req("/api/video/music/not-a-uuid/file"), ctx({ id: "not-a-uuid" }))).status).toBe(404);
  });
  it("a deleted track is gone", async () => {
    const { GET } = await import("@/app/api/video/music/[id]/file/route");
    const t = await lib.uploadTrack(owner, { business: "polar", fileName: "b.mp3", data: mp3 });
    await lib.deleteTrack(owner, t.id);
    box.s = owner;
    expect((await GET(req(`/api/video/music/${t.id}/file`), ctx({ id: t.id }))).status).toBe(404);
  });
  it("the route and the list never expose the storage key", async () => {
    const list = await lib.listTracks(owner, "polar");
    expect(JSON.stringify(list)).not.toMatch(/att\/|storageKey/u);
  });
});

describe("PATCH /api/posts/[id] metaAudio", () => {
  it("saves the sound into videoOptions without a re-render; null removes it; photos and carousels refuse it", async () => {
    const { PATCH } = await import("@/app/api/posts/[id]/route");
    const [reel] = await dbm.db().insert(dbm.schema.posts).values({ business: "polar", format: "reel", brief: "x", status: "draft", videoOptions: { removeSilence: true, maxDurationSec: 90, captions: false, endCard: false } }).returning();
    const [car] = await dbm.db().insert(dbm.schema.posts).values({ business: "polar", format: "carousel", brief: "x", status: "draft" }).returning();
    box.s = owner;
    const patch = (id: string, body: unknown) => PATCH(req(`/api/posts/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), ctx({ id }));
    const ok = await patch(reel.id, { metaAudio: { id: "9001", title: "Song", artist: "Duo", audioVolume: 80, videoVolume: 50 } });
    expect(ok.status).toBe(200);
    expect((await ok.json()).rerender).toBe(false);
    const [after] = await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, reel.id));
    expect(after.videoOptions?.metaAudio).toMatchObject({ id: "9001", title: "Song", audioVolume: 80, videoVolume: 50 });
    expect(after.videoOptions?.maxDurationSec).toBe(90); // the rest of the options stays
    expect(after.status).toBe("draft");
    expect((await patch(reel.id, { metaAudio: { id: "x-1", title: "bad" } })).status).toBe(400);
    expect((await patch(reel.id, { metaAudio: null })).status).toBe(200);
    const [gone] = await dbm.db().select().from(dbm.schema.posts).where(eq(dbm.schema.posts.id, reel.id));
    expect(gone.videoOptions?.metaAudio).toBeUndefined();
    expect(gone.videoOptions?.maxDurationSec).toBe(90);
    const no = await patch(car.id, { metaAudio: { id: "9001", title: "Song" } });
    expect(no.status).toBe(400);
    expect((await no.json()).error).toContain("только к Reels");
    box.s = homeMgr;
    expect((await patch(reel.id, { metaAudio: { id: "9001", title: "Song" } })).status).toBe(403);
  });
});

describe("GET /api/content/meta-audio", () => {
  const call = async (qs: string) => (await import("@/app/api/content/meta-audio/route")).GET(req(`/api/content/meta-audio?${qs}`));
  it("no Instagram of the business → a readable 409; the other business's person → 403", async () => {
    box.s = owner;
    const r = await call("business=polar");
    expect(r.status).toBe(409);
    expect((await r.json()).error).toContain("не подключён");
    box.s = homeMgr;
    expect((await call("business=polar")).status).toBe(403);
  });
  it("with a connection: trending / search go to Meta with the stored token, the answer has no token; permission error → «Нет доступа…»", async () => {
    await conns.saveConnection({ business: "polar", channel: "instagram", externalId: "17841400000000099", username: "polar", token: "SECRET_TOKEN_XYZ", scopes: ["instagram_basic", "instagram_content_publish"], status: "active" });
    const seen: URL[] = [];
    let mode: "ok" | "deny" = "ok";
    ig.setFetch((async (input: unknown) => {
      const u = new URL(String(input)); seen.push(u);
      return mode === "ok"
        ? new Response(JSON.stringify({ audio: [{ audio_id: "555", title: "Hit", display_artist: "A", download_url: "https://cdn.fbsbx.com/x.mp4" }] }), { status: 200 })
        : new Response(JSON.stringify({ error: { message: "(#10) Application does not have permission", code: 10 } }), { status: 403 });
    }) as typeof fetch);
    box.s = owner;
    const r = await call("business=polar&q=hit");
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body.items[0]).toMatchObject({ id: "555", title: "Hit", previewUrl: "https://cdn.fbsbx.com/x.mp4" });
    expect(body.trending).toBe(false);
    expect(JSON.stringify(body)).not.toContain("SECRET_TOKEN");
    expect(seen[0].pathname).toMatch(/\/ig_audio$/u);
    expect(seen[0].searchParams.get("access_token")).toBe("SECRET_TOKEN_XYZ");
    expect(seen[0].searchParams.get("search_query")).toBe("hit");
    expect((await (await call("business=polar")).json()).trending).toBe(true);
    mode = "deny";
    const d = await call("business=polar");
    expect(d.status).toBe(403);
    const dj = await d.json();
    expect(dj.error).toContain("Нет доступа к библиотеке звуков Meta");
    expect(dj.code).toBe("audio_permission");
    expect(JSON.stringify(dj)).not.toContain("SECRET_TOKEN");
  });
});
