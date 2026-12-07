/**
 * Server side of the automatic montage (controller 07.12): the request stored by «Ролик из материалов» (`doc.autoMontage`) is taken
 * ONCE, atomically, before the paid run starts — whichever browser, tab, incognito window or person opens the project first. The field is
 * removed from every stored version of the project that carries this request (compare on `at`), so a second claimer, a reload or a
 * restored older version never starts a second paid run. A NEW request (another `at`) can be claimed again.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

export async function claimAutoMontage(projectId: string, at: string): Promise<boolean> {
  return db().transaction(async (tx) => {
    // one claimer at a time per project; the second one waits and then finds the field gone
    await tx.select({ id: schema.videoProjects.id }).from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId)).for("update");
    const V = schema.videoVersions;
    const rows = await tx.update(V).set({ doc: sql`${V.doc} - 'autoMontage'` })
      .where(and(eq(V.projectId, projectId), sql`${V.doc}->'autoMontage'->>'at' = ${at}`))
      .returning({ version: V.version });
    return rows.length > 0;
  });
}
