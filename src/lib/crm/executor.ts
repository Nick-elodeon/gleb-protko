/**
 * «Исполнитель» (настройщик, 03-spec §3.2): владелец-роль, которого владелец бизнеса назвал в настройках.
 * Без миграции, два способа (первый главный):
 *   • `settings.executorUserId`: `{"userId": "<uuid>"}` — выбирается в «Настройки → Команда → Исполнитель»;
 *   • `settings.executors`: `{"emails": ["nikolai@…"]}` или массив почт (прежний способ, продолжает работать).
 * Только исполнитель видит на /settings блок «Для настройщика» (имена переменных, адреса вебхуков, старые формы токенов),
 * и ему уходят задачи по кнопке «Передать исполнителю» (`lib/crm/handoff.ts`).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { UserError } from "./errors";

export function parseExecutors(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { emails?: unknown }).emails : [];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").map((x) => x.trim().toLowerCase()).filter(Boolean) : [];
}

export function isExecutorEmail(email: string | null | undefined, list: string[]): boolean {
  return !!email && list.includes(email.trim().toLowerCase());
}

/** `settings.executorUserId` → user id (or null). */
export function parseExecutorUserId(value: unknown): string | null {
  const v = value && typeof value === "object" ? (value as { userId?: unknown }).userId : value;
  return typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null;
}

export type ExecutorUser = { id: string; name: string; email: string };

/** Who is the executor now: the chosen user, else the first active owner-role user from the old email list. `null`: nobody is named. */
export async function resolveExecutor(): Promise<ExecutorUser | null> {
  try {
    const rows = (await db().execute(sql`select key, value from settings where key in ('executorUserId', 'executors') and business is null`)) as unknown as { key: string; value: unknown }[];
    const chosen = parseExecutorUserId(rows.find((r) => r.key === "executorUserId")?.value);
    const U = schema.users;
    if (chosen) {
      const [u] = await db().select({ id: U.id, name: U.name, email: U.email }).from(U).where(and(eq(U.id, chosen), eq(U.active, true), eq(U.role, "owner")));
      if (u) return u;
    }
    const emails = parseExecutors(rows.find((r) => r.key === "executors")?.value);
    if (emails.length) {
      const list = await db().select({ id: U.id, name: U.name, email: U.email }).from(U).where(and(eq(U.active, true), eq(U.role, "owner"), inArray(sql`lower(${U.email})`, emails)));
      if (list[0]) return list[0];
    }
  } catch { /* settings table missing: nobody */ }
  return null;
}

/** The executor is the owner-role user named in the settings (the chosen one, or any e-mail of the old list); everybody else is not. */
export async function isExecutor(session: Pick<Session, "userId" | "role"> | null | undefined): Promise<boolean> {
  if (!session || session.role !== "owner") return false;
  try {
    const rows = (await db().execute(sql`select key, value from settings where key in ('executorUserId', 'executors') and business is null`)) as unknown as { key: string; value: unknown }[];
    if (parseExecutorUserId(rows.find((r) => r.key === "executorUserId")?.value) === session.userId) return true;
    const list = parseExecutors(rows.find((r) => r.key === "executors")?.value);
    if (!list.length) return false;
    const [u] = await db().select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, session.userId));
    return isExecutorEmail(u?.email, list);
  } catch { return false; }
}

/** Owner-role users who can be named as the executor (for the picker in «Команда»). */
export async function executorCandidates(): Promise<ExecutorUser[]> {
  const U = schema.users;
  return db().select({ id: U.id, name: U.name, email: U.email }).from(U).where(and(eq(U.active, true), eq(U.role, "owner"))).orderBy(U.name);
}

/** Name the executor (owner only, checked by the caller). `null` clears the choice (the old email list stays as a fallback). */
export async function setExecutorUserId(userId: string | null): Promise<void> {
  if (userId) {
    const [u] = await db().select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.id, userId), eq(schema.users.active, true), eq(schema.users.role, "owner")));
    if (!u) throw new UserError("Исполнителем может быть только владелец-настройщик с доступом в панель.", 422);
  }
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values ('executorUserId', null, ${JSON.stringify({ userId })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
}
