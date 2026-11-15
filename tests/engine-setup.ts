/**
 * Test database for the engine tests: migrations (resetDb; engine tables come from 0006, wave 4 tables from 0009)
 * and empty engine tables. No `drizzle-kit push`: the schema is whatever the migrations create.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { resetDb } from "./setup-db";

export async function resetEngineDb() {
  await resetDb();
  await db().execute(sql`truncate automation_rules, automation_runs, domain_events restart identity cascade`);
}
