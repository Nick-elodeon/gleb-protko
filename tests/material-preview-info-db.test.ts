/**
 * Owner 15.12: the preview of a material shows its size, length and the speech the server already recognised —
 * GET /api/pool/items/[id]/info. Read-only (nothing is queued), as closed as the file itself: pool.read on the business; the words of a
 * material with people only for those who may open its original.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { SignJWT } from "jose";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: { ingestAsset: "ingest-asset" }, enqueue, boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
let cookieValue = "";
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (n: string) => (n === "psa_session" && cookieValue ? { value: cookieValue } : undefined), set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;
const SECRET = () => new TextEncoder().encode(process.env.AUTH_SECRET ?? "dev-secret-change-me-please-32chars");
type U = typeof import("@/lib/db/schema").users.$inferSelect;
let owner: U, hsMgr: U, viewer: U;

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword("pw-123456"), ...over }).returning();
  return u;
}
async function login(u: U | null) {
  cookieValue = u ? await new SignJWT({ userId: u.id, role: "x", name: "x", pv: auth.passwordVersion(u.passwordHash) }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(SECRET()) : "";
}
async function info(id: string) {
  const r = await import("@/app/api/pool/items/[id]/info/route");
  return r.GET(new Request(`http://x/api/pool/items/${id}/info`), { params: Promise.resolve({ id }) });
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  owner = await mkUser("o@t", { role: "owner", job: "owner" });
  hsMgr = await mkUser("h@t", { role: "manager", businesses: ["homestory"] });
  viewer = await mkUser("v@t", { role: "viewer" });
});
afterAll(async () => { await dbm.closeDb(); });

describe("GET /api/pool/items/[id]/info", () => {
  it("owner: frame, length, size and the recognised speech (cloud words first); by material id or asset id; nothing queued", async () => {
    const { mkMaterial } = await import("./pool-helpers");
    const { WHISPER_ENGINE } = await import("@/lib/video-editor/speech-store");
    const m = await mkMaterial({ kind: "video", business: "polar", peopleState: "none", title: "IMG_2454.MOV" },
      { kind: "video", storageKey: `pool/v-${Date.now()}.mov`, mime: "video/quicktime", width: 1080, height: 1920, durationSec: 42.5, bytes: 300_000_000 });
    await D().insert(S().assetSpeech).values({ assetId: m.assetId, language: "ru", engine: WHISPER_ENGINE, words: [{ text: "Добро", start: 0, end: 0.4 }, { text: "пожаловать", start: 0.4, end: 1 }] });
    await login(owner);
    let r = await info(m.id);
    expect(r.status).toBe(200);
    let j = (await r.json()) as { info: { width: number; height: number; durationSec: number; bytes: number; name: string; speech: { text: string; language: string } | null } };
    expect(j.info).toMatchObject({ width: 1080, height: 1920, durationSec: 42.5, bytes: 300_000_000, name: "IMG_2454.MOV", speech: { text: "Добро пожаловать", language: "ru" } });
    await D().insert(S().assetSpeechCloud).values({ assetId: m.assetId, language: "lv", engine: "cloud:x", words: [{ text: "Laipni", start: 0, end: 0.4 }, { text: "lūdzam", start: 0.4, end: 1 }] });
    r = await info(m.assetId);
    j = await r.json();
    expect(j.info.speech).toEqual({ text: "Laipni lūdzam", language: "lv" });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("another business: 404; no session: 401; a bad id: 404", async () => {
    const { mkMaterial } = await import("./pool-helpers");
    const m = await mkMaterial({ kind: "video", business: "polar", peopleState: "none" }, { kind: "video", storageKey: `pool/w-${Date.now()}.mov`, mime: "video/mp4" });
    await login(hsMgr);
    expect((await info(m.id)).status).toBe(404);
    await login(null);
    expect((await info(m.id)).status).toBe(401);
    await login(owner);
    expect((await info("nope")).status).toBe(404);
  });

  it("people in the video: the words are not given to a viewer (nor anything of it); a video never recognised says nothing", async () => {
    const { mkMaterial } = await import("./pool-helpers");
    const { WHISPER_ENGINE } = await import("@/lib/video-editor/speech-store");
    const m = await mkMaterial({ kind: "video", business: null, peopleState: "present" }, { kind: "video", storageKey: `pool/p-${Date.now()}.mov`, mime: "video/mp4" });
    await D().insert(S().assetSpeech).values({ assetId: m.assetId, language: "ru", engine: WHISPER_ENGINE, words: [{ text: "личное", start: 0, end: 1 }] });
    await login(viewer);
    const r = await info(m.id);
    if (r.status === 200) expect(((await r.json()) as { info: { speech: unknown } }).info.speech).toBeNull();
    else expect(r.status).toBe(404);
    const silent = await mkMaterial({ kind: "video", business: null, peopleState: "none" }, { kind: "video", storageKey: `pool/s-${Date.now()}.mov`, mime: "video/mp4", transcriptSkip: "no_audio" });
    await login(owner);
    const j = (await (await info(silent.id)).json()) as { info: { speech: unknown; noSound?: boolean } };
    expect(j.info).toMatchObject({ speech: null, noSound: true });
  });
});
