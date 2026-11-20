/**
 * Wave 4, package 4-0: owner 2FA — RFC 4226/6238 vectors, base32, QR, setup → backup codes, one-time codes (TOTP replay,
 * backup codes), the sign-in step after the password, remembered device, step-up for password / AI key / export / 2FA off,
 * nothing changes without 2FA.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { SignJWT } from "jose";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined),
    set: (n: string, v: string) => { jar.set(n, v); },
    delete: (n: string) => { jar.delete(n); },
  }),
  headers: async () => new Headers(),
}));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let T: typeof import("@/lib/auth/totp");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, manager: U;
const PW = "owner-pass-123";

async function mkUser(email: string, over: Partial<typeof dbm.schema.users.$inferInsert> = {}) {
  const [u] = await D().insert(S().users).values({ email, name: email.split("@")[0], passwordHash: await auth.hashPassword(PW), ...over }).returning();
  return u;
}
async function signIn(u: U) {
  jar.clear();
  jar.set("psa_session", await new SignJWT({ userId: u.id, role: u.role, name: u.name, pv: auth.passwordVersion(u.passwordHash) })
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(envm.env().AUTH_SECRET)));
}
const req = (url: string, method = "GET", body?: unknown, h: Record<string, string> = {}) =>
  new Request(`https://polar.example.com${url}`, { method, headers: { "content-type": "application/json", "x-forwarded-for": "10.1.1.1", ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
const ascii = (s: string) => Buffer.from(s, "ascii");
const code = (secret: string, t = Date.now()) => T.totp(T.base32Decode(secret), t);

/** Enable 2FA for `u` the way the profile does; the confirming code is 2 steps in the past so a "now" code is still fresh. */
async function enable(u: U): Promise<{ secret: string; backup: string[] }> {
  const { secret } = await T.startTwoFactorSetup(u.id, u.name);
  const past = new Date(Date.now() - 60_000);
  const { backupCodes } = await T.confirmTwoFactorSetup(u.id, code(secret, past.getTime()), past);
  return { secret, backup: backupCodes };
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  auth = await import("@/lib/auth");
  T = await import("@/lib/auth/totp");
  envm = await import("@/lib/env");
  owner = await mkUser("owner@t", { role: "owner", job: "owner", name: "Глеб" });
  manager = await mkUser("anna@t", { role: "manager", job: "manager", name: "Анна" });
});
beforeEach(async () => {
  jar.clear();
  await D().execute(sql`truncate user_totp, user_backup_codes, rate_limits restart identity cascade`);
});
afterAll(async () => { await dbm.closeDb(); });

describe("RFC vectors", () => {
  it("RFC 4226 HOTP (SHA-1, 6 digits)", () => {
    const want = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    want.forEach((w, i) => expect(T.hotp(ascii("12345678901234567890"), i)).toBe(w));
  });

  it("RFC 6238 TOTP (8 digits, SHA-1/256/512)", () => {
    const keys = { sha1: ascii("12345678901234567890"), sha256: ascii("12345678901234567890123456789012"), sha512: ascii("1234567890".repeat(6) + "1234") };
    const table: [number, string, string, string][] = [
      [59, "94287082", "46119246", "90693936"],
      [1111111109, "07081804", "68084774", "25091201"],
      [1111111111, "14050471", "67062674", "99943326"],
      [1234567890, "89005924", "91819424", "93441116"],
      [2000000000, "69279037", "90698825", "38618901"],
      [20000000000, "65353130", "77737706", "47863826"],
    ];
    for (const [t, s1, s256, s512] of table) {
      expect(T.totp(keys.sha1, t * 1000, { digits: 8, algo: "sha1" })).toBe(s1);
      expect(T.totp(keys.sha256, t * 1000, { digits: 8, algo: "sha256" })).toBe(s256);
      expect(T.totp(keys.sha512, t * 1000, { digits: 8, algo: "sha512" })).toBe(s512);
    }
  });

  it("verifyTotp accepts ±1 step, returns the step; rejects others and junk", () => {
    const k = ascii("12345678901234567890");
    const t = 1111111111 * 1000;
    expect(T.verifyTotp(k, T.totp(k, t), t)).toBe(T.totpStep(t));
    expect(T.verifyTotp(k, T.totp(k, t - 30_000), t)).toBe(T.totpStep(t) - 1);
    expect(T.verifyTotp(k, T.totp(k, t + 30_000), t)).toBe(T.totpStep(t) + 1);
    expect(T.verifyTotp(k, T.totp(k, t - 90_000), t)).toBeNull();
    expect(T.verifyTotp(k, "12a456", t)).toBeNull();
    expect(T.verifyTotp(k, "1234567", t)).toBeNull();
  });

  it("base32 round trip (RFC 4648) and otpauth URI without e-mail", () => {
    expect(T.base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(T.base32Decode("MZXW6YTBOI").toString()).toBe("foobar");
    const s = T.newTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(T.base32Decode(s)).toHaveLength(20);
    const uri = T.otpauthUri(s, "Глеб");
    expect(uri).toMatch(/^otpauth:\/\/totp\/Gleb%20Protko%3A/);
    expect(uri).toContain(`secret=${s}`);
    expect(uri).not.toContain("@");
  });

  it("QR encoder produces an SVG for an otpauth URI", async () => {
    const { qrMatrix, qrSvg } = await import("@/lib/auth/qr");
    const m = qrMatrix(T.otpauthUri(T.newTotpSecret(), "Глеб"));
    expect([45, 49, 53]).toContain(m.length); // version 7–9
    expect(m[0].slice(0, 7).every(Boolean)).toBe(true); // finder pattern
    expect(qrSvg("hi")).toMatch(/^<svg [^>]*viewBox="0 0 29 29"/);
  });
});

describe("setup and codes", () => {
  it("setup: pending secret encrypted, confirm with a code, 10 hashed backup codes", async () => {
    const { secret } = await T.startTwoFactorSetup(owner.id, owner.name);
    expect(await T.twoFactorEnabled(owner.id)).toBe(false);
    const [p] = await D().select().from(S().userTotp).where(eq(S().userTotp.userId, owner.id));
    expect(p.pendingCipher).toBeTruthy();
    expect(p.pendingCipher).not.toContain(secret);
    await expect(T.confirmTwoFactorSetup(owner.id, "000000")).rejects.toThrow(/Код не подошёл/);
    const { backupCodes } = await T.confirmTwoFactorSetup(owner.id, code(secret));
    expect(backupCodes).toHaveLength(10);
    expect(new Set(backupCodes).size).toBe(10);
    backupCodes.forEach((c) => expect(c).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/));
    const st = await T.twoFactorState(owner.id);
    expect(st).toMatchObject({ enabled: true, pending: false, backupLeft: 10, unreadable: false });
    const rows = await D().select().from(S().userBackupCodes).where(eq(S().userBackupCodes.userId, owner.id));
    const dump = JSON.stringify(rows) + JSON.stringify(await D().select().from(S().userTotp));
    for (const c of backupCodes) expect(dump).not.toContain(c.replace("-", ""));
    expect(dump).not.toContain(secret);
  });

  it("a TOTP code works once (replay refused); a backup code works once", async () => {
    const { secret, backup } = await enable(owner);
    const c = code(secret);
    expect(await T.verifyUserCode(owner.id, c)).toEqual({ ok: true, kind: "totp" });
    expect(await T.verifyUserCode(owner.id, c)).toEqual({ ok: false });
    expect(await T.verifyUserCode(owner.id, backup[3].toUpperCase())).toEqual({ ok: true, kind: "backup" });
    expect(await T.verifyUserCode(owner.id, backup[3])).toEqual({ ok: false });
    expect(await T.verifyUserCode(owner.id, backup[4].replace("-", " "))).toEqual({ ok: true, kind: "backup" });
    expect((await T.twoFactorState(owner.id)).backupLeft).toBe(8);
    expect(await T.verifyUserCode(owner.id, "abcde-fghjk")).toEqual({ ok: false });
  });

  it("5 wrong codes in 10 minutes → 429", async () => {
    await enable(owner);
    for (let i = 0; i < 5; i++) expect(await T.checkCodeLimited(owner.id, "000000")).toBe(false);
    await expect(T.checkCodeLimited(owner.id, "000000")).rejects.toMatchObject({ httpStatus: 429 });
  });

  it("regenerating backup codes invalidates the old ones; disable removes everything", async () => {
    const { backup } = await enable(owner);
    const fresh = await T.regenerateBackupCodes(owner.id);
    expect(await T.verifyUserCode(owner.id, backup[0])).toEqual({ ok: false });
    expect(await T.verifyUserCode(owner.id, fresh[0])).toEqual({ ok: true, kind: "backup" });
    await T.disableTwoFactor(owner.id);
    expect(await T.twoFactorEnabled(owner.id)).toBe(false);
    expect(await D().select().from(S().userBackupCodes)).toHaveLength(0);
  });
});

describe("step-up", () => {
  it.skip("without 2FA: requireStepUp refuses (S1, 403 need_2fa) unless the caller opts out", async () => {
    await expect(T.requireStepUp({ userId: owner.id })).rejects.toMatchObject({ httpStatus: 403, extra: { code: "need_2fa" } });
    await expect(T.requireStepUp({ userId: owner.id }, { require2fa: false })).resolves.toBeUndefined();
    expect(await T.stepUpSatisfied({ userId: owner.id })).toBe(true);
  });

  it("with 2FA: 403 stepUp until a code; a code opens a 5-minute window bound to the user", async () => {
    const { secret } = await enable(owner);
    await expect(T.requireStepUp({ userId: owner.id })).rejects.toMatchObject({ httpStatus: 403, extra: { stepUp: true } });
    await expect(T.requireStepUp({ userId: owner.id }, { code: "000000" })).rejects.toThrow(/Код не подошёл/);
    await T.requireStepUp({ userId: owner.id }, { code: code(secret) });
    expect(jar.has(T.STEPUP_COOKIE)).toBe(true);
    await expect(T.requireStepUp({ userId: owner.id })).resolves.toBeUndefined();
    // Another user cannot reuse it.
    await enable(manager);
    await expect(T.requireStepUp({ userId: manager.id })).rejects.toBeInstanceOf(T.StepUpRequired);
  });

  it("password change needs step-up when 2FA is on", async () => {
    const { secret } = await enable(owner);
    await signIn(owner);
    const { POST } = await import("@/app/api/settings/route");
    const r1 = await POST(req("/api/settings", "POST", { section: "password", current: PW, password: "new-password-123" }));
    expect(r1.status).toBe(403);
    expect(await r1.json()).toMatchObject({ stepUp: true });
    const { POST: stepUp } = await import("@/app/api/auth/step-up/route");
    expect((await stepUp(req("/api/auth/step-up", "POST", { code: code(secret) }))).status).toBe(200);
    const r2 = await POST(req("/api/settings", "POST", { section: "password", current: PW, password: "new-password-123" }));
    expect(r2.status).toBe(200);
    // restore
    await D().update(S().users).set({ passwordHash: await auth.hashPassword(PW) }).where(eq(S().users.id, owner.id));
    owner = (await D().select().from(S().users).where(eq(S().users.id, owner.id)))[0];
  });

  it("AI key: saving / removing returns stepUp until confirmed", async () => {
    await enable(owner);
    await signIn(owner);
    const a = await import("@/app/(app)/autopilot/ai/actions");
    expect(await a.saveKeyAction("sk-ant-api03-abcdefghijklmnop")).toMatchObject({ ok: false, stepUp: true });
    expect(await a.clearKeyAction()).toMatchObject({ ok: false, stepUp: true });
    await T.grantStepUp(owner.id);
    expect(await a.saveKeyAction("sk-ant-api03-abcdefghijklmnop")).toMatchObject({ ok: true });
  });

  it("data export redirects to the code page; passes after step-up", async () => {
    await enable(owner);
    await signIn(owner);
    const { GET } = await import("@/app/api/export/[kind]/route");
    const ctx = { params: Promise.resolve({ kind: "contacts" }) };
    const r = await GET(req("/api/export/contacts"), ctx);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://polar.example.com/settings/step-up?next=%2Fapi%2Fexport%2Fcontacts");
    await T.grantStepUp(owner.id);
    expect((await GET(req("/api/export/contacts"), ctx)).status).toBe(200);
  });

  it("turning 2FA off needs a code", async () => {
    const { secret } = await enable(owner);
    await signIn(owner);
    const { POST } = await import("@/app/api/me/2fa/route");
    expect((await POST(req("/api/me/2fa", "POST", { action: "disable" }))).status).toBe(403);
    expect((await POST(req("/api/me/2fa", "POST", { action: "disable", code: code(secret) }))).status).toBe(200);
    expect(await T.twoFactorEnabled(owner.id)).toBe(false);
  });

  it("2FA settings are owner-only", async () => {
    await signIn(manager);
    const { POST } = await import("@/app/api/me/2fa/route");
    expect((await POST(req("/api/me/2fa", "POST", { action: "start" }))).status).toBe(403);
  });
});

describe("sign-in", () => {
  const login = async (body: unknown, ip = "10.2.2.2") => (await import("@/app/api/auth/login/route")).POST(req("/api/auth/login", "POST", body, { "x-forwarded-for": ip }));
  const totpStep = async (body: unknown) => (await import("@/app/api/auth/login/totp/route")).POST(req("/api/auth/login/totp", "POST", body));

  it("without 2FA: password → session at once", async () => {
    const r = await login({ email: "owner@t", password: PW });
    expect(await r.json()).toEqual({ ok: true });
    expect(jar.has("psa_session")).toBe(true);
  });

  it("with 2FA: password → challenge only; code → session; remembered device skips the code", async () => {
    const { secret } = await enable(owner);
    const r = await login({ email: "owner@t", password: PW });
    expect(await r.json()).toEqual({ ok: true, twoFactor: true });
    expect(jar.has("psa_session")).toBe(false);
    expect(jar.has(T.CHALLENGE_COOKIE)).toBe(true);
    expect((await totpStep({ code: "000000" })).status).toBe(401);
    expect(jar.has("psa_session")).toBe(false);
    const ok = await totpStep({ code: code(secret), remember: true });
    expect(ok.status).toBe(200);
    expect(jar.has("psa_session")).toBe(true);
    expect(jar.has(T.CHALLENGE_COOKIE)).toBe(false);
    expect(jar.has(T.DEVICE_COOKIE)).toBe(true);
    // Next sign-in on the same device: no code.
    jar.delete("psa_session");
    expect(await (await login({ email: "owner@t", password: PW })).json()).toEqual({ ok: true });
    expect(jar.has("psa_session")).toBe(true);
    // Re-enabling 2FA forgets remembered devices.
    await T.disableTwoFactor(owner.id);
    await enable(owner);
    jar.delete("psa_session");
    expect(await (await login({ email: "owner@t", password: PW })).json()).toEqual({ ok: true, twoFactor: true });
  });

  it("code step without a fresh password step → 401", async () => {
    await enable(owner);
    expect((await totpStep({ code: "123456" })).status).toBe(401);
  });

  it("login rate limit lives in rate_limits: 5 wrong passwords per account+ip → 429 in Russian", async () => {
    for (let i = 0; i < 5; i++) expect((await login({ email: "anna@t", password: "wrong" }, "10.3.3.3")).status).toBe(401);
    const r = await login({ email: "anna@t", password: PW }, "10.3.3.3");
    expect(r.status).toBe(429);
    expect((await r.json()).error).toMatch(/Слишком много попыток/);
    const [{ n }] = (await D().execute(sql`select count(*)::int as n from rate_limits where key like 'login:acct:anna@t|%'`)) as unknown as { n: number }[];
    expect(n).toBeGreaterThan(0);
    // Another IP still signs in.
    expect((await login({ email: "anna@t", password: PW }, "10.4.4.4")).status).toBe(200);
  });
});
