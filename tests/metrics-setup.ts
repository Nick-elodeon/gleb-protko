/** Тестовая база пакета 3C: миграции (resetDb, включая 0007_wave3) + очистка своих таблиц. */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { resetDb } from "./setup-db";

export async function resetMetricsDb() {
  await resetDb();
  await db().execute(sql`truncate metric_daily, goals, lab_bindings, automation_rules, automation_runs, domain_events, approvals, passes restart identity cascade`);
}
