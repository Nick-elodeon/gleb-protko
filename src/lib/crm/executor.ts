/**
 * «Исполнитель» (настройщик, 03-spec §3.2): владелец-роль, которого владелец бизнеса назвал в настройке `executors`.
 * Без миграции: строка в `settings` (key `executors`, business null), значение `{"emails": ["nikolai@…"]}` или просто массив почт.
 * Включить: `insert into settings (key, business, value) values ('executors', null, '{"emails":["…"]}')`.
 * Только исполнитель видит на /settings блок «Для настройщика» (имена переменных, адреса вебхуков, старые формы токенов).
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";

export function parseExecutors(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { emails?: unknown }).emails : [];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").map((x) => x.trim().toLowerCase()).filter(Boolean) : [];
}

export function isExecutorEmail(email: string | null | undefined, list: string[]): boolean {
  return !!email && list.includes(email.trim().toLowerCase());
}

export async function isExecutor(session: Pick<Session, "userId" | "role"> | null | undefined): Promise<boolean> {
  if (!session || session.role !== "owner") return false;
  try {
    const rows = (await db().execute(sql`select value from settings where key = 'executors' and business is null limit 1`)) as unknown as { value: unknown }[];
    const list = parseExecutors(rows[0]?.value);
    if (!list.length) return false;
    const [u] = await db().select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, session.userId));
    return isExecutorEmail(u?.email, list);
  } catch { return false; }
}
