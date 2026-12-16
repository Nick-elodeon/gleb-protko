/**
 * Speech recognition key in the panel (owner): stored encrypted, masked, never returned; provider choice; env fallback; «Проверить» (fetch mocked);
 * owner-only server actions with step-up; the transcribe path uses the stored key first.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box = vi.hoisted(() => ({ s: null as null | Record<string, unknown>, stepUp: true }));
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getSession: async () => box.s }));
vi.mock("@/lib/auth/totp", async (orig) => {
  const m = await orig<typeof import("@/lib/auth/totp")>();
  return { ...m, requireStepUp: vi.fn(async () => { if (!box.stepUp) throw new m.StepUpRequired("Введите код"); }) };
});

const OWNER = "00000000-0000-4000-8000-000000000001";
const KEY_EL = "xi-secret-ELEVEN-1234567890";
const KEY_OA = "sk-secret-OPENAI-abcdefghij";
const fetchMock = vi.fn();
let cfg: typeof import("@/lib/stt-config");
let cache: typeof import("@/lib/stt-cache");
let stt: typeof import("@/lib/stt");
let envm: typeof import("@/lib/env");
let actions: typeof import("@/app/(app)/autopilot/ai/actions");
let dbm: typeof import("@/lib/db");
const actor = { kind: "user", id: OWNER } as never;
const mgr = (o = {}) => ({ userId: OWNER, role: "manager", name: "M", job: "manager", businesses: ["homestory"], flags: { finance: true, health: false, export: false, approve: false }, approveLimitCents: null, features: {}, ...o });

beforeAll(async () => {
  await resetDb();
  dbm = await import("@/lib/db");
  await dbm.db().execute(sql`insert into users (id, email, name, role, password_hash) values (${OWNER}, 'o@x.test', 'Owner', 'owner', 'x') on conflict do nothing`);
  cfg = await import("@/lib/stt-config"); cache = await import("@/lib/stt-cache"); stt = await import("@/lib/stt"); envm = await import("@/lib/env");
  actions = await import("@/app/(app)/autopilot/ai/actions");
});
beforeEach(async () => {
  await dbm.db().execute(sql`truncate integration_credentials`);
  cache.setSttCache(undefined);
  for (const k of ["STT_PROVIDER", "OPENAI_API_KEY", "ELEVENLABS_API_KEY"]) delete process.env[k];
  envm.resetEnvCache();
  box.s = { ...mgr(), role: "owner", businesses: ["homestory", "polar"] }; box.stepUp = true;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ text: "" }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("store / mask / never return", () => {
  it("encrypts the key, shows only the last 4, and the status never carries the key", async () => {
    await cfg.setSttKey("elevenlabs", KEY_EL, actor);
    const [row] = await dbm.db().execute(sql`select secret_cipher, secret_hint, meta, status, provider from integration_credentials`) as unknown as Record<string, string>[];
    expect(row.provider).toBe("stt"); expect(row.status).toBe("active");
    expect(row.secret_cipher).not.toContain("ELEVEN"); expect(JSON.stringify(row.meta)).not.toContain("ELEVEN");
    const st = await cfg.sttStatus();
    expect(st).toMatchObject({ connected: true, source: "settings", provider: "elevenlabs", hint: "…7890" });
    expect(JSON.stringify(st)).not.toContain("ELEVEN");
    const audit = await dbm.db().execute(sql`select changes from audit_log`) as unknown as { changes: unknown }[];
    expect(JSON.stringify(audit)).not.toContain(KEY_EL);
  });
  it("replacing revokes the old key (one active row); «Отключить» deletes the ciphertext", async () => {
    await cfg.setSttKey("elevenlabs", KEY_EL, actor);
    await cfg.setSttKey("openai", KEY_OA, actor);
    expect(((await dbm.db().execute(sql`select 1 from integration_credentials where status = 'active'`)) as unknown as unknown[]).length).toBe(1);
    expect((await cfg.sttStatus()).provider).toBe("openai");
    await cfg.clearSttKey(actor);
    expect(((await dbm.db().execute(sql`select 1 from integration_credentials where secret_cipher is not null`)) as unknown as unknown[]).length).toBe(0);
    expect((await cfg.sttStatus()).connected).toBe(false);
  });
  it("rejects a wrong provider and a key with spaces / too short", async () => {
    await expect(cfg.setSttKey("gemini" as never, KEY_EL, actor)).rejects.toThrow();
    await expect(cfg.setSttKey("openai", "short", actor)).rejects.toThrow();
    await expect(cfg.setSttKey("openai", "has space inside key", actor)).rejects.toThrow();
  });
});

describe("provider selection and env fallback", () => {
  it("stored key first (ElevenLabs request with xi-api-key); a change works at once without restart", async () => {
    process.env.STT_PROVIDER = "openai"; process.env.OPENAI_API_KEY = "sk-env-key-0000000"; envm.resetEnvCache();
    expect((await cfg.getSttConfig())?.source).toBe("env");
    await cfg.setSttKey("elevenlabs", KEY_EL, actor);
    expect(await cfg.getSttConfig()).toMatchObject({ provider: "elevenlabs", key: KEY_EL, source: "settings" });
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ text: " Sveiki " }), { status: 200 }));
    expect(await stt.transcribe(Buffer.from("x"), "a.webm", "audio/webm", {})).toBe("Sveiki");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("elevenlabs.io"); expect((init.headers as Record<string, string>)["xi-api-key"]).toBe(KEY_EL);
    await cfg.setSttKey("openai", KEY_OA, actor);
    await stt.transcribe(Buffer.from("x"), "a.webm", "audio/webm", {});
    const [url2, init2] = fetchMock.mock.calls[1];
    expect(String(url2)).toContain("api.openai.com"); expect((init2.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY_OA}`);
    expect(await stt.timedSttProvider()).toBe("openai");
  });
  it("without a stored key the env is used; after «Отключить» the env fallback returns; nothing configured = null", async () => {
    expect(await cfg.getSttConfig()).toBeNull();
    expect(await stt.transcribe(Buffer.from("x"), "a.webm", "audio/webm", {})).toBeNull();
    process.env.STT_PROVIDER = "elevenlabs"; process.env.ELEVENLABS_API_KEY = "env-eleven-key-000"; envm.resetEnvCache();
    expect(await cfg.getSttConfig()).toMatchObject({ provider: "elevenlabs", source: "env" });
    await cfg.setSttKey("openai", KEY_OA, actor);
    expect((await cfg.getSttConfig())?.source).toBe("settings");
    await cfg.clearSttKey(actor);
    expect(await cfg.getSttConfig()).toMatchObject({ source: "env" });
  });
  it("integrationStatus().stt follows the stored key after warmStt", async () => {
    await cfg.warmStt(); expect(envm.integrationStatus().stt).toBe(false);
    await cfg.setSttKey("elevenlabs", KEY_EL, actor);
    await cfg.warmStt(); expect(envm.integrationStatus().stt).toBe(true);
    await cfg.clearSttKey(actor);
    await cfg.warmStt(); expect(envm.integrationStatus().stt).toBe(false);
  });
  it("an unreadable stored key is not used and does not crash", async () => {
    await cfg.setSttKey("elevenlabs", KEY_EL, actor);
    await dbm.db().execute(sql`update integration_credentials set secret_kid = 'k9:nope'`);
    cache.setSttCache(undefined);
    expect(await cfg.getSttConfig()).toBeNull();
    expect((await cfg.sttStatus()).unreadable).toBe(true);
  });
});

describe("«Проверить» (fetch mocked)", () => {
  it("ok: a 1-second silent WAV goes to the chosen provider, health ok", async () => {
    await cfg.setSttKey("elevenlabs", KEY_EL, actor);
    const r = await cfg.checkStt();
    expect(r).toMatchObject({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    const f = (init.body as FormData).get("file") as File;
    expect(f.size).toBe(44 + 32_000);
    expect((await cfg.sttStatus()).health).toBe("ok");
  });
  it("401 → Russian error naming the key, health broken; 402/429, 5xx and network failures have their own texts; the key never appears", async () => {
    await cfg.setSttKey("openai", KEY_OA, actor);
    fetchMock.mockImplementation(async () => new Response("bad", { status: 401 }));
    const bad = await cfg.checkStt();
    expect(bad).toMatchObject({ ok: false }); expect((bad as { error: string }).error).toMatch(/ключ не принят/);
    expect((await cfg.sttStatus()).health).toBe("broken");
    fetchMock.mockImplementation(async () => new Response("x", { status: 429 }));
    expect(((await cfg.checkStt()) as { error: string }).error).toMatch(/кредит|лимит/);
    fetchMock.mockImplementation(async () => { throw new Error(`boom ${KEY_OA}`); });
    const net = (await cfg.checkStt()) as { error: string };
    expect(net.error).toMatch(/не удалось связаться/); expect(net.error).not.toContain(KEY_OA);
  });
  it("no key anywhere → «Ключ не задан», no request", async () => {
    expect(await cfg.checkStt()).toMatchObject({ ok: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("server actions: owner only, step-up", () => {
  it("a manager cannot save, clear or check", async () => {
    box.s = mgr();
    expect(await actions.saveSttKeyAction("elevenlabs", KEY_EL)).toMatchObject({ ok: false });
    expect(await actions.clearSttKeyAction()).toMatchObject({ ok: false });
    expect(await actions.checkSttAction()).toMatchObject({ ok: false });
    expect((await cfg.sttStatus()).connected).toBe(false);
    box.s = null;
    expect(await actions.saveSttKeyAction("elevenlabs", KEY_EL)).toMatchObject({ ok: false });
  });
  it("the owner saves (message carries the hint only), checks and disables; without a fresh 2FA code save and clear ask for step-up", async () => {
    box.stepUp = false;
    expect(await actions.saveSttKeyAction("elevenlabs", KEY_EL)).toMatchObject({ ok: false, stepUp: true });
    expect(await actions.clearSttKeyAction()).toMatchObject({ ok: false, stepUp: true });
    box.stepUp = true;
    const saved = await actions.saveSttKeyAction("elevenlabs", KEY_EL);
    expect(saved).toMatchObject({ ok: true }); expect(JSON.stringify(saved)).not.toContain("ELEVEN");
    expect(await actions.checkSttAction()).toMatchObject({ ok: true });
    expect(await actions.saveSttKeyAction("nope", KEY_EL)).toMatchObject({ ok: false });
    expect(await actions.clearSttKeyAction()).toMatchObject({ ok: true });
    expect((await cfg.sttStatus()).connected).toBe(false);
  });
});
