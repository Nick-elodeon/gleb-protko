import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";
import { env } from "../env";

type DB = ReturnType<typeof drizzle<typeof schema>>;

const g = globalThis as unknown as { __polarDb?: DB; __polarSql?: ReturnType<typeof postgres> };

export function sqlClient() {
  if (!g.__polarSql) g.__polarSql = postgres(env().DATABASE_URL, { max: 10, prepare: false });
  return g.__polarSql;
}

export function db(): DB {
  if (!g.__polarDb) g.__polarDb = drizzle(sqlClient(), { schema });
  return g.__polarDb;
}

export async function closeDb() {
  await g.__polarSql?.end({ timeout: 5 });
  g.__polarSql = undefined;
  g.__polarDb = undefined;
}

export { schema };
