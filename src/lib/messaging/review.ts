/** «Принято без правок» (SPEC §7): the review mark of an AI run, one writer for every 5A agent. */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import type { AiRunReview } from "../db/schema";

/** Mark a run once (the first human verdict stays). Returns false when the run does not exist or was already marked. */
export async function markReview(runId: string | null | undefined, review: AiRunReview, note?: string): Promise<boolean> {
  if (!runId) return false;
  const rows = await db().update(schema.aiRuns).set({ review, reviewNote: note?.slice(0, 300) ?? null })
    .where(and(eq(schema.aiRuns.id, runId), isNull(schema.aiRuns.review))).returning({ id: schema.aiRuns.id });
  return rows.length > 0;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
/** accepted when the person kept the text as it was, edited otherwise. */
export const reviewOfText = (draft: string, final: string): AiRunReview => (norm(draft) === norm(final) ? "accepted" : "edited");
