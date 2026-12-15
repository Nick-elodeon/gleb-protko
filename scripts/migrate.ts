import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, closeDb } from "../src/lib/db";
import { boss, stopBoss, useWorkerBoss } from "../src/lib/queue";

async function main() {
  await migrate(db(), { migrationsFolder: "./drizzle" });
  console.log("✓ app schema migrated");
  const { seedEstimateLessons } = await import("../src/lib/estimates/learn-seed");
  console.log(`✓ estimate lessons seeded (${await seedEstimateLessons()} new)`);
  useWorkerBoss();
  await boss(); // creates/updates the pgboss schema and queues
  console.log("✓ job queue ready");
  await stopBoss();
  await closeDb();
}
main().catch((e) => { console.error(e); process.exit(1); });
