/** Small global JSON values of the protection in `settings` (no migration): heartbeat, LIA flag, quiet-hours bypass. */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

export async function readKv<T>(key: string): Promise<T | null> {
  const rows = (await db().execute(sql`select value from settings where key = ${key} and business is null limit 1`)) as unknown as { value: unknown }[];
  const v = rows[0]?.value;
  return v && typeof v === "object" ? (v as T) : null;
}

export async function writeKv(key: string, value: unknown, now = new Date()): Promise<void> {
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${key}, null, ${JSON.stringify(value)}::jsonb, ${now.toISOString()}::timestamptz)
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = excluded.updated_at`);
}
