import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { eq } from "drizzle-orm";
import { env } from "./env";
import { db, schema } from "./db";

const COOKIE = "psa_session";
const secret = () => new TextEncoder().encode(env().AUTH_SECRET);

export type Session = { userId: string; role: "owner" | "editor" | "viewer"; name: string; pv?: string };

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

export async function createSession(s: Session) {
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
    const p = payload as unknown as Session;
    // Re-check against the DB: deleted/deactivated users, role changes and password changes take effect immediately.
    const [u] = await db().select().from(schema.users).where(eq(schema.users.id, p.userId));
    if (!u || !u.active || (p.pv && p.pv !== passwordVersion(u.passwordHash))) return null;
    return { userId: u.id, role: u.role, name: u.name ?? p.name, pv: p.pv };
  } catch {
    return null;
  }
}

export async function getSession(): Promise<Session | null> {
  return readSessionToken((await cookies()).get(COOKIE)?.value);
}

export async function requireSession(minRole: Session["role"] = "viewer"): Promise<Session> {
  const s = await getSession();
  if (!s) throw new HttpError(401, "Нужно войти");
  const rank = { viewer: 0, editor: 1, owner: 2 } as const;
  if (rank[s.role] < rank[minRole]) throw new HttpError(403, "Недостаточно прав");
  return s;
}

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const SESSION_COOKIE = COOKIE;
