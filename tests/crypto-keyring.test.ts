/**
 * M0-2 (MARKETING-PLAN §5.1): keyring. The current kid writes, every known kid reads; changing the current kid never breaks
 * reading; `rewrap`/`crypto.rewrap` move secrets to the current kid; `integration_credentials` keep secrets encrypted only.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let crypto: typeof import("@/lib/crypto");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
const k2 = randomBytes(32).toString("base64");
const k3 = randomBytes(32).toString("base64");

function setKeys(keys?: string, current?: string) {
  if (keys === undefined) delete process.env.ENCRYPTION_KEYS; else process.env.ENCRYPTION_KEYS = keys;
  if (current === undefined) delete process.env.ENCRYPTION_KEY_CURRENT; else process.env.ENCRYPTION_KEY_CURRENT = current;
  envm.resetEnvCache();
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  crypto = await import("@/lib/crypto");
  envm = await import("@/lib/env");
  await resetDb();
});
afterEach(() => setKeys());
afterAll(async () => { setKeys(); await dbm.closeDb(); });

describe("keyring (pure)", () => {
  it("without ENCRYPTION_KEYS nothing changes: legacy kid formula, legacy format", () => {
    setKeys();
    const raw = envm.env().ENCRYPTION_KEY ?? envm.env().AUTH_SECRET;
    expect(crypto.currentKid()).toBe(`k1:${createHash("sha256").update(`kid:${raw}`).digest("hex").slice(0, 8)}`);
    const c = crypto.encrypt("секрет");
    expect(c).not.toContain("$");
    expect(crypto.decrypt(c)).toBe("секрет");
    expect(crypto.canReadKid(crypto.currentKid())).toBe(true);
    expect(crypto.canReadKid("k1:deadbeef")).toBe(false);
  });

  it("switching the current kid keeps old ciphertexts readable; new ones carry the kid", () => {
    setKeys();
    const legacyCipher = crypto.encrypt("старый");
    const legacyKid = crypto.currentKid();
    setKeys(`k2:${k2}`, "k2");
    expect(crypto.currentKid()).toBe("k2");
    expect(crypto.decrypt(legacyCipher)).toBe("старый");
    expect(crypto.canReadKid(legacyKid)).toBe(true);
    const c2 = crypto.encrypt("новый");
    expect(c2.startsWith("k2$")).toBe(true);
    expect(crypto.kidOf(c2)).toBe("k2");
    expect(crypto.kidOf(legacyCipher)).toBe(legacyKid);
    // k2 → k3 as current, k2 still listed: both read.
    setKeys(`k2:${k2},k3:${k3}`, "k3");
    expect(crypto.decrypt(c2)).toBe("новый");
    expect(crypto.decrypt(legacyCipher)).toBe("старый");
    const w = crypto.rewrap(c2);
    expect(w).toMatchObject({ kid: "k3", changed: true });
    expect(crypto.decrypt(w.cipher)).toBe("новый");
    expect(crypto.rewrap(w.cipher).changed).toBe(false);
    // Default current = the last key.
    setKeys(`k2:${k2},k3:${k3}`);
    expect(crypto.currentKid()).toBe("k3");
    // A removed key is no longer readable (explicit error, not garbage).
    setKeys(`k3:${k3}`, "k3");
    expect(() => crypto.decrypt(c2)).toThrow(/kid/);
    expect(crypto.canReadKid("k2")).toBe(false);
  });

  it("tampered ciphertext fails (GCM), malformed configuration is refused", () => {
    setKeys(`k2:${k2}`, "k2");
    const c = crypto.encrypt("x".repeat(20));
    const bad = c.slice(0, -4) + (c.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => crypto.decrypt(bad)).toThrow();
    setKeys(`k2:${k2}`, "k9");
    expect(() => crypto.currentKid()).toThrow(/ENCRYPTION_KEY_CURRENT/);
    setKeys("garbage-without-kid");
    expect(() => crypto.currentKid()).toThrow(/ENCRYPTION_KEYS/);
    setKeys(`k2:${k2},k2:${k3}`);
    expect(() => crypto.currentKid()).toThrow(/повторяется/);
  });

  it("production with AUTH_SECRET as the encryption key is reported at start", () => {
    expect(crypto.encryptionStartProblem({ NODE_ENV: "production" })).toMatch(/ENCRYPTION_KEYS/);
    expect(crypto.encryptionStartProblem({ NODE_ENV: "production", ENCRYPTION_KEYS: `k2:${k2}` })).toBeNull();
    expect(crypto.encryptionStartProblem({ NODE_ENV: "development" })).toBeNull();
  });
});

describe("stored secrets survive a kid change; crypto.rewrap moves them", () => {
  it("social connection token, AI key, integration credential: readable after the switch, rewrapped to the new kid", async () => {
    setKeys();
    const { saveConnection, tokenOf } = await import("@/lib/content/publish/connections");
    const cfg = await import("@/lib/ai/config");
    const creds = await import("@/lib/integrations/credentials");
    const [owner] = await D().insert(S().users).values({ email: "o@k", name: "O", passwordHash: "x", role: "owner", job: "owner" }).returning();
    const actor = { kind: "user" as const, id: owner.id };
    await saveConnection({ business: "polar", channel: "instagram", externalId: "1784", token: "IGAAtoken-legacy-1234567890", scopes: [] } as never, actor);
    await cfg.setApiKey("sk-ant-api03-legacy-key-000000", actor);
    const cred = await creds.saveCredential({ provider: "google_ads", business: "polar", authMode: "oauth_refresh", secret: "1//0legacy-refresh-token-abcdef", actor });
    const legacyKid = crypto.currentKid();

    setKeys(`k2:${k2}`, "k2");
    const [conn] = await D().select().from(S().socialConnections);
    expect(conn.tokenKid).toBe(legacyKid);
    expect(tokenOf(conn)).toBe("IGAAtoken-legacy-1234567890");
    expect((await cfg.resolveApiKey()).key).toBe("sk-ant-api03-legacy-key-000000");
    expect(await creds.readSecret(cred.id)).toBe("1//0legacy-refresh-token-abcdef");

    const { rewrapAll } = await import("@/lib/integrations/rewrap");
    const r = await rewrapAll();
    expect(r.current).toBe("k2");
    expect(r.updated).toMatchObject({ social_connections: 1, ai_config: 1, integration_credentials: 1 });
    expect(r.unreadable).toBe(0);
    const [conn2] = await D().select().from(S().socialConnections);
    expect(conn2.tokenKid).toBe("k2");
    expect(conn2.tokenCipher!.startsWith("k2$")).toBe(true);
    expect(tokenOf(conn2)).toBe("IGAAtoken-legacy-1234567890");
    expect((await cfg.resolveApiKey()).key).toBe("sk-ant-api03-legacy-key-000000");
    const [row] = await D().select().from(S().integrationCredentials).where(eq(S().integrationCredentials.id, cred.id));
    expect(row.secretKid).toBe("k2");
    expect(await creds.readSecret(cred.id)).toBe("1//0legacy-refresh-token-abcdef");
    // Second run: nothing left to do.
    expect((await rewrapAll()).updated).toEqual({});

    // k2 → k3 (k2 stays listed): still readable before and after rewrap.
    setKeys(`k2:${k2},k3:${k3}`, "k3");
    expect(tokenOf((await D().select().from(S().socialConnections))[0])).toBe("IGAAtoken-legacy-1234567890");
    await rewrapAll();
    setKeys(`k3:${k3}`, "k3");
    expect(tokenOf((await D().select().from(S().socialConnections))[0])).toBe("IGAAtoken-legacy-1234567890");
    expect(await creds.readSecret(cred.id)).toBe("1//0legacy-refresh-token-abcdef");
  });
});

describe("integration_credentials", () => {
  it("only ciphertext in the row, hint in the view, meta without secrets, revoke deletes the ciphertext (audited)", async () => {
    setKeys(`k2:${k2}`, "k2");
    const creds = await import("@/lib/integrations/credentials");
    const actor = { kind: "system" as const };
    const secret = "EAAGm0PX4ZCpsBAKsecretmetatoken1234";
    const v = await creds.saveCredential({ provider: "meta_ads", business: "polar", authMode: "system_user_token", secret, scopes: ["ads_read"], meta: { appId: "123" }, actor });
    expect(JSON.stringify(v)).not.toContain(secret);
    expect(v).toMatchObject({ hasSecret: true, unreadable: false, secretHint: "…1234", status: "pending" });
    expect("secretCipher" in v).toBe(false);
    const [row] = await D().select().from(S().integrationCredentials).where(eq(S().integrationCredentials.id, v.id));
    expect(row.secretCipher).not.toContain(secret);
    expect(row.secretKid).toBe("k2");
    await expect(creds.saveCredential({ provider: "meta_ads", authMode: "system_user_token", secret, meta: { token: "ya29.a0AfH6SMBxxxxxxxxxxxxxxxx" }, actor })).rejects.toThrow(/meta/);
    await creds.revokeCredential(v.id, actor);
    const [gone] = await D().select().from(S().integrationCredentials).where(eq(S().integrationCredentials.id, v.id));
    expect(gone).toMatchObject({ status: "revoked", secretCipher: null, secretKid: null });
    await expect(creds.readSecret(v.id)).rejects.toThrow();
    const audit = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, v.id));
    expect(audit.map((a) => a.action).sort()).toEqual(["create", "status"]);
    expect(JSON.stringify(audit)).not.toContain(secret);
  });
});
