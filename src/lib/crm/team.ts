import { randomInt } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { db, schema } from "../db";
import type { Job, User } from "../db/schema";
import { hashPassword, normalizeRole, type Role } from "../auth";
import { NotFound, UserError } from "./errors";

const ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/l/I

/** 14 characters, shown once. The person changes it in Settings → «Мой пароль». */
export function tempPassword(len = 14): string {
  return Array.from({ length: len }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

/** Safe view of a user: never the hash. The legacy role `editor` is shown as `manager`. */
export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, role: normalizeRole(u.role), job: u.job, businesses: u.businesses, active: u.active, createdAt: u.createdAt });

/** Default job for a permission level (D-42): the form «Добавить человека» (wave 1C) sets it explicitly. */
const jobFor = (role: Role): Job => (role === "owner" ? "owner" : role === "staff" ? "master" : "manager");

export async function createUser(p: { email: string; name: string; role: User["role"] }) {
  const role = normalizeRole(p.role);
  const email = p.email.trim().toLowerCase();
  const [dup] = await db().select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
  if (dup) throw new UserError(`Пользователь «${email}» уже есть. Откройте его в списке: можно сбросить пароль или вернуть доступ.`, 409);
  const pw = tempPassword();
  const [user] = await db().insert(schema.users).values({ email, name: p.name.trim(), role, job: jobFor(role), ...(role === "owner" ? { canFinance: true, canHealth: true, canExport: true, canApprove: true } : {}), passwordHash: await hashPassword(pw), active: true }).returning();
  return { user, tempPassword: pw };
}

async function otherActiveOwners(exceptId: string) {
  const rows = await db().select({ id: schema.users.id }).from(schema.users)
    .where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true), ne(schema.users.id, exceptId)));
  return rows.length;
}

/**
 * Change role / access / name, or reset the password (returns a new temporary password; all sessions of that user stop working
 * because the password fingerprint changes). The last active owner can be neither deactivated nor demoted, and nobody can
 * deactivate themselves.
 */
export async function updateUser(id: string, p: { role?: User["role"]; active?: boolean; name?: string; resetPassword?: boolean }, actorId: string) {
  const [cur] = await db().select().from(schema.users).where(eq(schema.users.id, id));
  if (!cur) throw new NotFound("Сотрудник не найден.");
  const losesOwner = (p.active === false && cur.role === "owner") || (p.role !== undefined && p.role !== "owner" && cur.role === "owner");
  if (losesOwner && cur.active && (await otherActiveOwners(id)) === 0) {
    throw new UserError("Это единственный владелец: без него никто не сможет управлять доступом. Сначала назначьте другого владельца.", 409);
  }
  if (p.active === false && id === actorId) throw new UserError("Нельзя отключить собственный доступ. Попросите другого владельца.", 409);
  let pw: string | undefined;
  const set: Partial<typeof schema.users.$inferInsert> = {
    ...(p.role ? { role: normalizeRole(p.role), ...(normalizeRole(p.role) !== normalizeRole(cur.role) ? { job: jobFor(normalizeRole(p.role)) } : {}) } : {}), ...(p.active !== undefined ? { active: p.active } : {}), ...(p.name ? { name: p.name } : {}),
  };
  if (p.resetPassword) { pw = tempPassword(); set.passwordHash = await hashPassword(pw); }
  if (!Object.keys(set).length) return { user: cur, tempPassword: undefined };
  const [user] = await db().update(schema.users).set(set).where(eq(schema.users.id, id)).returning();
  return { user, tempPassword: pw };
}
