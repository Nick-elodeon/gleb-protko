/** A person used the AI draft («Подставить ответ») and sent the reply: that is the verdict on the draft. */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import { markReview, reviewOfText } from "./review";

export async function settleDraftAfterSend(conversationId: string, runId: string, sentText: string): Promise<void> {
  const [run] = await db().select({ output: schema.aiRuns.output, entityId: schema.aiRuns.entityId, agentKey: schema.aiRuns.agentKey }).from(schema.aiRuns).where(eq(schema.aiRuns.id, runId));
  if (!run || run.agentKey !== "inbound_triage" || run.entityId !== conversationId) return;
  const draft = String((run.output as { reply?: unknown } | null)?.reply ?? "");
  if (draft) await markReview(runId, reviewOfText(draft, sentText));
  // The pending approval of this draft is settled by the reply itself: nothing left to decide.
  await db().update(schema.approvals).set({ status: "cancelled", closedReason: "Ответ отправлен из диалога", decidedAt: new Date(), decidedVia: "system" })
    .where(and(eq(schema.approvals.kind, "message.send"), eq(schema.approvals.entityType, "conversation"), eq(schema.approvals.entityId, conversationId), eq(schema.approvals.aiRunId, runId), eq(schema.approvals.status, "pending")));
}
