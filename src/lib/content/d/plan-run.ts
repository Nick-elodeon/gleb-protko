/**
 * Execution of the `content.plan` decision (registered in `content/kinds.ts`, lazily imported there).
 * Approve: the run's proposals become the plan — drafts on their days (`createDrafts`) or just `planned`.
 * Reject: handled by the consumer in `rules.ts` (`dropPlanIdeas`), proposals go to «убранные» and can be restored.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Approval } from "@/lib/db/schema";
import type { RunContext } from "@/lib/approvals/registry";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { draftFromIdea } from "./ideas";

export async function runPlanApproval(a: Approval, ctx: RunContext): Promise<void> {
  const pl = (a.editedPayload ?? a.payload) as { runId?: string; ideaIds?: string[]; createDrafts?: boolean };
  const runId = pl.runId ?? a.entityId;
  if (!runId) return;
  const ids = pl.ideaIds ?? [];
  const rows = ids.length ? await db().select().from(schema.contentIdeas).where(and(inArray(schema.contentIdeas.id, ids), eq(schema.contentIdeas.planRunId, runId), eq(schema.contentIdeas.status, "new"))) : [];
  const by = ctx.actorId ?? null;
  for (const idea of rows) {
    await withTx(async (tx) => {
      await tx.update(schema.contentIdeas).set({ status: "planned", used: false, updatedAt: new Date() }).where(eq(schema.contentIdeas.id, idea.id));
      await mutate(tx, { entityType: "content_idea", entityId: idea.id, actor: userActor(by), changes: { status: ["new", "planned"] } });
    });
    if (pl.createDrafts !== false && idea.business) await draftFromIdea({ ...idea, status: "planned" }, by);
  }
  await db().update(schema.planRuns).set({ status: "accepted", approvalId: a.id, finishedAt: new Date() }).where(eq(schema.planRuns.id, runId));
}

/** Rejected / cancelled plan: proposals leave the plan but stay restorable (status `dropped`). */
export async function dropPlanIdeas(runId: string, status: "rejected" | "cancelled" = "rejected"): Promise<number> {
  const rows = await db().update(schema.contentIdeas).set({ status: "dropped", used: true, updatedAt: new Date() })
    .where(and(eq(schema.contentIdeas.planRunId, runId), eq(schema.contentIdeas.status, "new"))).returning({ id: schema.contentIdeas.id });
  await db().update(schema.planRuns).set({ status }).where(and(eq(schema.planRuns.id, runId), eq(schema.planRuns.status, "done")));
  return rows.length;
}
