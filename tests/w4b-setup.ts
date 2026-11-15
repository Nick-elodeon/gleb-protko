/** Test database for 4B (feedback): migrations (0009 creates `feedback`) + truncate. */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { resetEngineDb } from "./engine-setup";

export async function resetFeedbackDb() {
  await resetEngineDb();
  await db().execute(sql`truncate feedback restart identity cascade`);
}
