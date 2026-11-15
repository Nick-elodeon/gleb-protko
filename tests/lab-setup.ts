/**
 * Test database for the lab tests (3B): migrations (resetDb, incl. 0007_wave3) + truncate of the lab tables.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { resetDb } from "./setup-db";

export async function resetLabDb() {
  await resetDb();
  await db().execute(sql`truncate lab_items, lab_measurements, lab_reports, lab_bindings, metric_daily, ai_runs, domain_events, goals restart identity cascade`);
}
