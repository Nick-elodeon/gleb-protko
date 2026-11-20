/**
 * Owner 2FA (wave 4, package 4-0; SPEC §9.6, D-43): TOTP RFC 6238 (HMAC-SHA1, 6 digits, 30 s, ±1 step),
 * backup codes (scrypt, one-time), the sign-in step after the password, «запомнить устройство» 30 days, step-up.
 *
 * - The secret is encrypted like the AI key: `encrypt()` (AES-256-GCM, key from ENCRYPTION_KEY / AUTH_SECRET) + `kid`.
 * - A code is accepted once: `user_totp.last_step` only moves forward (conditional update).
 * - Without 2FA enabled sign-in is password only; `requireStepUp()` REFUSES dangerous actions (S1, 403 `need_2fa`) unless the caller
 *   passes `require2fa: false` explicitly (password change, social connections: owner decision 2026-11-18).
 *
 * Step-up (dangerous actions: password, AI key, data export, turning 2FA off):
 *   await requireStepUp(session, { code: body.stepUpCode });   // 403 {error, stepUp: true} → the client asks for a code
 * A confirmed code is remembered for 5 minutes (httpOnly cookie `psa_su`, bound to the user and the password version).
 */
import { createHmac, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { and, eq, isNull, or, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { encrypt, decrypt, currentKid, canReadKid } from "../crypto";
import { env } from "../env";
import { mutate, userActor, withTx } from "../mutate";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: { N: number; r: number; p: number }) => Promise<Buffer>;

// ------------------------------------------------------------------ RFC 4648 base32

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("Неверный секрет (base32)");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ------------------------------------------------------------------ RFC 4226 / 6238

export type TotpAlgo = "sha1" | "sha256" | "sha512";
export type TotpOptions = { step?: number; digits?: number; algo?: TotpAlgo; t0?: number };

export function hotp(key: Buffer, counter: number | bigint, digits = 6, algo: TotpAlgo = "sha1"): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac(algo, key).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const totpStep = (timeMs: number, step = 30, t0 = 0) => Math.floor((Math.floor(timeMs / 1000) - t0) / step);

export function totp(key: Buffer, timeMs: number, o: TotpOptions = {}): string {
  return hotp(key, totpStep(timeMs, o.step ?? 30, o.t0 ?? 0), o.digits ?? 6, o.algo ?? "sha1");
}

/** The matched step (for replay protection) or null. `window` steps before/after are accepted (clock drift). */
export function verifyTotp(key: Buffer, code: string, timeMs: number, window = 1, o: TotpOptions = {}): number | null {
  const digits = o.digits ?? 6;
  const c = code.replace(/\s/g, "");
  if (!new RegExp(`^\\d{${digits}}$`).test(c)) return null;
  const now = totpStep(timeMs, o.step ?? 30, o.t0 ?? 0);
  for (let d = -window; d <= window; d++) {
    const s = now + d;
    if (s < 0) continue;
    const want = Buffer.from(hotp(key, s, digits, o.algo ?? "sha1"));
    if (timingSafeEqual(want, Buffer.from(c))) return s;
  }
  return null;
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export const TOTP_ISSUER = "Gleb Protko";

/** otpauth:// URI for authenticator apps (Google Authenticator, 1Password, Aegis…). No e-mail in the label. */
export function otpauthUri(secretB32: string, account: string, issuer = TOTP_ISSUER): string {
  const label = encodeURIComponent(`${issuer}:${account || "owner"}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// ------------------------------------------------------------------ backup codes

const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const BACKUP_CODES = 10;

export function newBackupCode(): string {
  let s = "";
  for (let i = 0; i < 10; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

export const normalizeBackupCode = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, "");

const SCRYPT = { N: 1 << 14, r: 8, p: 1 };

export async function hashBackupCode(code: string): Promise<string> {
  const salt = randomBytes(16);
  const h = await scrypt(normalizeBackupCode(code), salt, 32, SCRYPT);
  return `${salt.toString("hex")}:${h.toString("hex")}`;
}

export async function backupCodeMatches(code: string, stored: string): Promise<boolean> {
  const [saltHex, hashHex] = stored.split(":");
  if (!saltHex || !hashHex) return false;
  const h = await scrypt(normalizeBackupCode(code), Buffer.from(saltHex, "hex"), 32, SCRYPT);
  const want = Buffer.from(hashHex, "hex");
  return want.length === h.length && timingSafeEqual(want, h);
}

// ------------------------------------------------------------------ storage

/** Fingerprint of the encryption key (same formula as the AI key, src/lib/ai/config.ts `currentKid`). */
const kid = (): string => currentKid();

export type TwoFactorState = { enabled: boolean; enabledAt: Date | null; pending: boolean; backupLeft: number; unreadable: boolean };

async function row(userId: string) {
  const [r] = await db().select().from(schema.userTotp).where(eq(schema.userTotp.userId, userId));
  return r ?? null;
}

export async function twoFactorEnabled(userId: string): Promise<boolean> {
  const r = await row(userId);
  return !!r?.secretCipher && !!r.enabledAt;
}

export async function twoFactorState(userId: string): Promise<TwoFactorState> {
  const r = await row(userId);
  const enabled = !!r?.secretCipher && !!r?.enabledAt;
  const [c] = enabled
    ? await db().select({ n: sql<number>`count(*)::int` }).from(schema.userBackupCodes).where(and(eq(schema.userBackupCodes.userId, userId), isNull(schema.userBackupCodes.usedAt)))
    : [{ n: 0 }];
  return { enabled, enabledAt: r?.enabledAt ?? null, pending: !!r?.pendingCipher, backupLeft: Number(c?.n ?? 0), unreadable: enabled && !!r?.kid && !canReadKid(r.kid) };
}

export class TwoFactorError extends Error {
  httpStatus = 400;
}

/** Step 1 of enabling: a new secret (stored encrypted as «pending»), returned once for the QR. */
export async function startTwoFactorSetup(userId: string, account: string): Promise<{ secret: string; uri: string }> {
  const secret = newTotpSecret();
  await db().insert(schema.userTotp).values({ userId, pendingCipher: encrypt(secret), pendingAt: new Date(), kid: kid(), updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.userTotp.userId, set: { pendingCipher: encrypt(secret), pendingAt: new Date(), updatedAt: new Date() } });
  return { secret, uri: otpauthUri(secret, account) };
}

/** Step 2: the first code from the app confirms the secret. Returns the backup codes (shown once). */
export async function confirmTwoFactorSetup(userId: string, code: string, now = new Date()): Promise<{ backupCodes: string[] }> {
  const r = await row(userId);
  if (!r?.pendingCipher || !r.pendingAt || now.getTime() - r.pendingAt.getTime() > 30 * 60_000) {
    throw new TwoFactorError("Настройка устарела. Нажмите «Включить» ещё раз и отсканируйте новый QR-код.");
  }
  const secret = decrypt(r.pendingCipher);
  const step = verifyTotp(base32Decode(secret), code, now.getTime());
  if (step === null) throw new TwoFactorError("Код не подошёл. Проверьте время на телефоне и введите новый код из приложения.");
  const codes = Array.from({ length: BACKUP_CODES }, newBackupCode);
  const hashes = await Promise.all(codes.map(hashBackupCode));
  await withTx(async (tx) => {
    await tx.update(schema.userTotp).set({ secretCipher: r.pendingCipher, pendingCipher: null, pendingAt: null, kid: kid(), enabledAt: now, lastStep: step, updatedAt: now })
      .where(eq(schema.userTotp.userId, userId));
    await tx.delete(schema.userBackupCodes).where(eq(schema.userBackupCodes.userId, userId));
    await tx.insert(schema.userBackupCodes).values(hashes.map((codeHash) => ({ userId, codeHash })));
    await mutate(tx, { entityType: "user", entityId: userId, actor: userActor(userId), changes: { twoFactor: [false, true] } });
  });
  return { backupCodes: codes };
}

/** New set of backup codes (the old ones stop working). Call after `requireStepUp`. */
export async function regenerateBackupCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: BACKUP_CODES }, newBackupCode);
  const hashes = await Promise.all(codes.map(hashBackupCode));
  await withTx(async (tx) => {
    await tx.delete(schema.userBackupCodes).where(eq(schema.userBackupCodes.userId, userId));
    await tx.insert(schema.userBackupCodes).values(hashes.map((codeHash) => ({ userId, codeHash })));
    await mutate(tx, { entityType: "user", entityId: userId, actor: userActor(userId), changes: { backupCodes: ["old", "new"] } });
  });
  return codes;
}

/** Turn 2FA off. Call after `requireStepUp`. */
export async function disableTwoFactor(userId: string, actorId = userId): Promise<void> {
  await withTx(async (tx) => {
    await tx.delete(schema.userTotp).where(eq(schema.userTotp.userId, userId));
    await tx.delete(schema.userBackupCodes).where(eq(schema.userBackupCodes.userId, userId));
    await mutate(tx, { entityType: "user", entityId: userId, actor: userActor(actorId), changes: { twoFactor: [true, false] } });
  });
}

export type CodeCheck = { ok: true; kind: "totp" | "backup" } | { ok: false };

/**
 * Check a code typed by the user: 6 digits → TOTP (each step once), anything else → a backup code (each code once).
 * No rate limiting here — callers count failures (`totp:<userId>`).
 */
export async function verifyUserCode(userId: string, code: string, now = new Date()): Promise<CodeCheck> {
  const r = await row(userId);
  if (!r?.secretCipher || !r.enabledAt) return { ok: false };
  const c = (code ?? "").trim();
  if (/^\d{3}\s?\d{3}$/.test(c)) {
    let secret: string;
    try { secret = decrypt(r.secretCipher); } catch { return { ok: false }; }
    const step = verifyTotp(base32Decode(secret), c.replace(/\s/g, ""), now.getTime());
    if (step === null) return { ok: false };
    // Replay protection: only a newer step than the last accepted one wins (atomic).
    const [u] = await db().update(schema.userTotp).set({ lastStep: step, updatedAt: now })
      .where(and(eq(schema.userTotp.userId, userId), or(isNull(schema.userTotp.lastStep), lt(schema.userTotp.lastStep, step))))
      .returning({ userId: schema.userTotp.userId });
    return u ? { ok: true, kind: "totp" } : { ok: false };
  }
  const norm = normalizeBackupCode(c);
  if (norm.length !== 10) return { ok: false };
  const codes = await db().select().from(schema.userBackupCodes).where(and(eq(schema.userBackupCodes.userId, userId), isNull(schema.userBackupCodes.usedAt)));
  for (const bc of codes) {
    if (await backupCodeMatches(norm, bc.codeHash)) {
      const [used] = await db().update(schema.userBackupCodes).set({ usedAt: now })
        .where(and(eq(schema.userBackupCodes.id, bc.id), isNull(schema.userBackupCodes.usedAt))).returning({ id: schema.userBackupCodes.id });
      return used ? { ok: true, kind: "backup" } : { ok: false };
    }
  }
  return { ok: false };
}

// ------------------------------------------------------------------ cookies: sign-in challenge, remembered device, step-up

const secretKey = () => new TextEncoder().encode(env().AUTH_SECRET);
export const CHALLENGE_COOKIE = "psa_2fa";
export const DEVICE_COOKIE = "psa_dev";
export const STEPUP_COOKIE = "psa_su";
export const CHALLENGE_TTL_S = 5 * 60;
export const DEVICE_TTL_S = 30 * 86_400;
export const STEPUP_TTL_S = 5 * 60;

type Claims = { userId: string; kind: "2fa" | "device" | "stepup"; pv?: string; tv?: number };

async function sign(c: Claims, ttlS: number): Promise<string> {
  return new SignJWT(c).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(`${ttlS}s`).sign(secretKey());
}

async function read(token: string | undefined, kind: Claims["kind"]): Promise<Claims | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secretKey());
    const c = payload as unknown as Claims;
    return c.kind === kind && typeof c.userId === "string" ? c : null;
  } catch {
    return null;
  }
}

const cookieOpts = (maxAge: number) => ({ httpOnly: true, sameSite: "strict" as const, secure: env().NODE_ENV === "production", path: "/", maxAge });

/** After a correct password: remember who is signing in for 5 minutes (no session yet). */
export async function issueLoginChallenge(userId: string, pv: string): Promise<void> {
  (await cookies()).set(CHALLENGE_COOKIE, await sign({ userId, kind: "2fa", pv }, CHALLENGE_TTL_S), cookieOpts(CHALLENGE_TTL_S));
}

export async function readLoginChallenge(): Promise<{ userId: string; pv: string } | null> {
  const c = await read((await cookies()).get(CHALLENGE_COOKIE)?.value, "2fa");
  return c?.pv ? { userId: c.userId, pv: c.pv } : null;
}

export async function clearLoginChallenge(): Promise<void> {
  (await cookies()).delete(CHALLENGE_COOKIE);
}

/** «Запомнить это устройство на 30 дней»: bound to the moment 2FA was enabled (turning it off and on forgets devices). */
export async function rememberDevice(userId: string): Promise<void> {
  const r = await row(userId);
  if (!r?.enabledAt) return;
  (await cookies()).set(DEVICE_COOKIE, await sign({ userId, kind: "device", tv: r.enabledAt.getTime() }, DEVICE_TTL_S), cookieOpts(DEVICE_TTL_S));
}

export async function deviceRemembered(userId: string): Promise<boolean> {
  const c = await read((await cookies()).get(DEVICE_COOKIE)?.value, "device");
  if (!c || c.userId !== userId) return false;
  const r = await row(userId);
  return !!r?.enabledAt && r.enabledAt.getTime() === c.tv;
}

/** 403 «подтвердите кодом»: `route()` answers `{ error, stepUp: true }`; server actions return it as an error text. */
export class StepUpRequired extends Error {
  httpStatus = 403;
  extra = { stepUp: true };
  constructor(message = "Подтвердите действие кодом из приложения-аутентификатора.") {
    super(message);
  }
}

/**
 * S1: a dangerous action asked of a user without 2FA. Not a code prompt (there is nothing to type): the user turns 2FA on in
 * Profile first. Answer: 403 `{ error, code: "need_2fa", need2fa: true, twoFactorRequired: true }`.
 */
export const NEED_2FA_MESSAGE = "Включите двухфакторный вход: для этого действия нужен код из приложения. Это займёт 2 минуты (Профиль → Вход с кодом).";
export class TwoFactorRequired extends Error {
  httpStatus = 403;
  extra = { code: "need_2fa", need2fa: true, twoFactorRequired: true };
  constructor(message = NEED_2FA_MESSAGE) {
    super(message);
  }
}

/** Marketing actions that move money or hand out ad/social tokens: they need 2FA turned on, not just a fresh step-up. */
export { decisionNeeds2fa as kindNeeds2fa } from "./danger";

async function stepUpFresh(userId: string): Promise<boolean> {
  const c = await read((await cookies()).get(STEPUP_COOKIE)?.value, "stepup");
  return !!c && c.userId === userId;
}

/** Mark the session as freshly confirmed for 5 minutes. */
export async function grantStepUp(userId: string): Promise<void> {
  (await cookies()).set(STEPUP_COOKIE, await sign({ userId, kind: "stepup" }, STEPUP_TTL_S), cookieOpts(STEPUP_TTL_S));
}

/** Failed codes per user: 5 in 10 minutes, then 429 (login step and step-up share the counter). */
export const CODE_RATE = { max: 5, windowMs: 10 * 60_000 };

/**
 * Check a code typed by the user with the failure counter. Throws `RateLimited` (429) after 5 wrong codes in 10 minutes.
 */
export async function checkCodeLimited(userId: string, code: string): Promise<boolean> {
  const { peekRate, hitRate, RateLimited } = await import("../links/rate-limit");
  const key = `totp:${userId}`;
  const p = await peekRate(key, CODE_RATE);
  if (!p.ok) throw new RateLimited(p.retryAfterSec);
  const r = await verifyUserCode(userId, code);
  if (r.ok) return true;
  await hitRate(key, CODE_RATE);
  return false;
}

/**
 * Guard for dangerous actions (S1). No 2FA → `TwoFactorRequired` (403 `need_2fa`), unless the caller opts out with
 * `require2fa: false` (only for actions the owner explicitly allowed without 2FA).
 * Fresh step-up (≤5 min) → passes. A correct `code` → passes and starts a fresh 5-minute window. Otherwise throws
 * `StepUpRequired` (403, `{ stepUp: true }`).
 */
export async function requireStepUp(session: { userId: string }, opts: { code?: string | null; require2fa?: boolean } = {}): Promise<void> {
  // Решение владельца 20.11.2026: двухфакторный вход не требуется нигде. Включивший 2FA сам по-прежнему подтверждает кодом.
  if (!(await twoFactorEnabled(session.userId))) return;
  if (opts.code) {
    if (await checkCodeLimited(session.userId, opts.code)) {
      await grantStepUp(session.userId);
      return;
    }
    throw new StepUpRequired("Код не подошёл. Введите новый код из приложения или резервный код.");
  }
  if (await stepUpFresh(session.userId)) return;
  throw new StepUpRequired();
}

/** Non-throwing variant for GET downloads: redirect to `/settings/step-up?next=…` when false. */
export async function stepUpSatisfied(session: { userId: string }, opts: { require2fa?: boolean } = {}): Promise<boolean> {
  // GET downloads and OAuth starts (export, Meta connect): without 2FA they stay open unless the caller asks `require2fa: true`.
  if (!(await twoFactorEnabled(session.userId))) return true;
  return stepUpFresh(session.userId);
}
