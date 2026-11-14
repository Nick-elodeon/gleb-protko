import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** Счётчик «К отправке»: невыполненные задачи с готовым текстом (draft) в видимых бизнесах. */
export async function outboxCount(biz: ("polar" | "homestory")[]): Promise<number> {
  const [r] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.done, false), isNotNull(schema.tasks.draft),
      sql`(${schema.tasks.business} is null or ${schema.tasks.business} in (${sql.join(biz.map((b) => sql`${b}`), sql`, `)}))`));
  return r?.n ?? 0;
}
