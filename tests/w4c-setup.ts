/** 4C test database: migrations (0009 creates consent_records, waivers) and empty 4C tables. */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { resetEngineDb } from "./engine-setup";

export async function resetW4c() {
  await resetEngineDb();
  await db().execute(sql`truncate consent_records, waivers, client_links, rate_limits, user_totp, user_backup_codes restart identity cascade`);
}
