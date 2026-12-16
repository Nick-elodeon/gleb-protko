import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { env } from "./env";
import { db, schema } from "./db";
import type { Business, Job, User } from "./db/schema";
import { loadFeatureFlags } from "./auth/flags";
import { normalizeLocale, type Locale } from "@/i18n/core";
import { setLocaleCookie } from "./locale";

const COOKIE = "psa_session";
const secret = () => new TextEncoder().encode(env().AUTH_SECRET);

/** Permission level (D-42). `editor` is the legacy name of `manager`: sessions never carry it. */
export type Role = "owner" | "manager" | "staff" | "viewer";
export type UserFlags = { finance: boolean; health: boolean; export: boolean; approve: boolean };

/**
 * Server session. Loaded from the DB on every request (role/flag changes and deactivation apply immediately).
 * Contract for wave 0B/1: `session.job` (tab bar, «Сегодня»), `session.flags`, `session.features`, `can(session, …)`.
 */
export type Session = {
  userId: string;
  role: Role;
  name: string;
  pv?: string;
  job: Job;
  businesses: Business[];
  flags: UserFlags;
  approveLimitCents: number | null;
  /** Feature flags from settings `features` (cached 60 s), e.g. `nav.decisions`, `nav.autopilot`. */
  features: Record<string, boolean>;
  /** Язык интерфейса из `users.locale` (`ru` по умолчанию). */
  locale?: Locale;
  /** 0058: section toggles of the person (null/absent = the role decides alone); read by `can()` for `nav.*` only. */
  sections?: { allow: string[]; grant?: string[] } | null;
};
/** What the JWT carries; everything else is re-read from the DB. */
export type TokenClaims = Pick<Session, "userId" | "name" | "pv"> & { role: string; /** Версия входов пользователя (`users.session_version`): после отключения старые токены не принимаются. */ sv?: number };

export const normalizeRole = (r: string): Role => (r === "editor" ? "manager" : r === "owner" || r === "staff" || r === "viewer" ? r : "manager");

/** Build a session from a user row (also used by tests and the Telegram bot). */
export async function sessionFromUser(u: User, pv?: string): Promise<Session> {
  const role = normalizeRole(u.role);
  const owner = role === "owner";
  return {
    userId: u.id, role, name: u.name, pv, job: (u.job ?? "manager") as Job,
    businesses: owner || !u.businesses?.length ? ["polar", "homestory"] : u.businesses,
    flags: { finance: owner || u.canFinance, health: owner || u.canHealth, export: owner || u.canExport, approve: owner || u.canApprove },
    approveLimitCents: u.approveLimitCents ?? null,
    features: await loadFeatureFlags(),
    locale: normalizeLocale(u.locale),
    sections: owner ? null : u.sections ?? null,
  };
}

/** Password fingerprint stored in the token: changing the password invalidates all existing sessions. */
export function passwordVersion(passwordHash: string) {
  return createHash("sha256").update(passwordHash).digest("hex").slice(0, 16);
}

export async function hashPassword(pw: string) {
  return bcrypt.hash(pw, 12);
}

export async function verifyLogin(email: string, password: string) {
  const [u] = await db().select().from(schema.users).where(eq(schema.users.email, email.trim().toLowerCase()));
  if (!u || !u.active) return null;
  return (await bcrypt.compare(password, u.passwordHash)) ? u : null;
}

/** Запомнить время последнего входа (экран «Команда»). Не мешает входу, если запись не удалась. */
export async function markLogin(userId: string) {
  await db().update(schema.users).set({ lastLoginAt: new Date() }).where(eq(schema.users.id, userId)).catch(() => undefined);
}

export async function createSession(s: TokenClaims, locale?: string | null) {
  if (locale) await setLocaleCookie(normalizeLocale(locale));
  const token = await new SignJWT(s).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("30d").sign(secret());
  (await cookies()).set(COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: env().NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 30,
  });
}

export async function destroySession() {
  (await cookies()).delete(COOKIE);
}

export async function readSessionToken(token: string | undefined): Promise<Session | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    const p = payload as unknown as TokenClaims;
    // Re-check against the DB: deleted/deactivated users, role changes and password changes take effect immediately.
    const [u] = await db().select().from(schema.users).where(eq(schema.users.id, p.userId));
    if (!u || !u.active || (p.pv && p.pv !== passwordVersion(u.passwordHash))) return null;
    // Отключение сотрудника увеличивает `session_version`: токен, выданный раньше, не оживает и после возврата доступа.
    if ((p.sv ?? 0) !== (u.sessionVersion ?? 0)) return null;
    return sessionFromUser(u, p.pv);
  } catch {
    return null;
  }
}

export async function getSession(): Promise<Session | null> {
  return readSessionToken((await cookies()).get(COOKIE)?.value);
}

const RANK: Record<Role, number> = { viewer: 0, staff: 1, manager: 2, owner: 3 };

/**
 * Coarse route guard. `"editor"` (legacy) = manager or owner; staff passes only `"staff"`/`"viewer"` guards —
 * fine-grained rules (own tasks, own orders) go through `can()` from `@/lib/auth/can`.
 */
export async function requireSession(minRole: Role | "editor" = "viewer"): Promise<Session> {
  const s = await getSession();
  if (!s) throw new HttpError(401, "Нужно войти");
  if (RANK[s.role] < RANK[normalizeRole(minRole)]) throw new HttpError(403, "Недостаточно прав");
  return s;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const SESSION_COOKIE = COOKIE;
