/**
 * Execution of the `content.plan` decision (registered in `content/kinds.ts`, lazily imported there).
 * Approve: the run's proposals become the plan — with the AI ready, posts of the next 72 h are written at once and the rest by the
 * job `content-idea-drafts` (idea-drafts.ts); without the AI, empty drafts on their days (`createDrafts`) or just `planned`.
 * Reject: handled by the consumer in `rules.ts` (`dropPlanIdeas`), proposals go to «убранные» and can be restored.
 */
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Approval, Business } from "@/lib/db/schema";
import type { RunContext } from "@/lib/approvals/registry";
import { mutate, userActor, withTx, type Tx } from "@/lib/mutate";
import { aiReady } from "@/lib/ai";
import { draftFromIdea } from "./ideas";

/** Ideas within this horizon are written as posts right away (the plan «Да» and the job `content-idea-drafts`). */
export const DRAFT_AHEAD_MS = 72 * 3_600_000;

/** Owner 13.12: plan ideas are never turned into posts by themselves — only «Реализовать» makes a post. */
export const AUTO_DRAFTS_OFF = true;

export async function runPlanApproval(a: Approval, ctx: RunContext): Promise<void> {
  const pl = (a.editedPayload ?? a.payload) as { runId?: string; ideaIds?: string[]; createDrafts?: boolean };
  const runId = pl.runId ?? a.entityId;
  if (!runId) return;
  await acceptPlanIdeas(runId, pl.ideaIds ?? [], pl.createDrafts !== false, ctx.actorId ?? null, a.id);
}

/**
 * Round 8 (owner 14.12): the per-idea step of approving a plan — one proposal («new» of the run) becomes a planned idea in the calendar.
 * The plan «Да» runs it for every proposal; «Взять в план» of the proposals block runs it for one (plan-proposals.ts). Audited.
 * AUTO_DRAFTS_OFF: nothing else happens (no post is made by itself). Returns false when the idea was not a proposal any more.
 */
export async function markIdeaAccepted(tx: Tx, ideaId: string, by: string | null, via?: string): Promise<boolean> {
  const [row] = await tx.update(schema.contentIdeas).set({ status: "planned", used: false, updatedAt: new Date() })
    .where(and(eq(schema.contentIdeas.id, ideaId), eq(schema.contentIdeas.status, "new"))).returning({ id: schema.contentIdeas.id });
  if (!row) return false;
  await mutate(tx, { entityType: "content_idea", entityId: ideaId, actor: by ? userActor(by) : { kind: "system" }, changes: { status: ["new", "planned"], ...(via ? { via: [null, via] } : {}) } });
  return true;
}

/** The run's proposals become the plan (+ drafts on their days). Shared by the «Да» on the card and the level-4 executor. */
async function acceptPlanIdeas(runId: string, ids: string[], createDrafts: boolean, by: string | null, approvalId: string | null): Promise<number> {
  const rows = ids.length ? await db().select().from(schema.contentIdeas).where(and(inArray(schema.contentIdeas.id, ids), eq(schema.contentIdeas.planRunId, runId), eq(schema.contentIdeas.status, "new"))) : [];
  const ai = createDrafts && rows.length ? await aiReady().catch(() => false) : false;
  const soon = Date.now() + DRAFT_AHEAD_MS;
  for (const idea of rows) {
    await withTx((tx) => markIdeaAccepted(tx, idea.id, by));
    // owner 13.12: the accepted plan stays ideas; a post is made only by «Реализовать» (no drafts on their days, no AI writing)
    if (AUTO_DRAFTS_OFF || !createDrafts || !idea.business) continue;
    // With the AI ready: the next 72 h become written posts now, later days wait for the job `content-idea-drafts`
    // (so a post is written close to its day, with fresh materials). Without the AI: empty drafts on their days, as before.
    if (!ai) await draftFromIdea({ ...idea, status: "planned" }, by);
    else if (!idea.plannedAt || idea.plannedAt.getTime() <= soon) {
      await draftFromIdea({ ...idea, status: "planned" }, by, { autoGenerate: true }).catch((e) => console.error("[plan] draft", (e as Error).message));
    }
  }
  await db().update(schema.planRuns).set({ status: "accepted", approvalId, finishedAt: new Date() }).where(eq(schema.planRuns.id, runId));
  return rows.length;
}

/**
 * Исполнитель уровня 4 для `content.plan` (03-spec §7.4): если владелец разрешил «Контент-план без вашего Да» и уровень
 * сейчас 4 (`tierFor` через `proposeAction`: пресет, стоп, правила владельца), план принимается сам — без карточки, с записью
 * в журнале ИИ. Иначе — false, и вызывающий кладёт обычную карточку (предложение привязывается к ней через `linkProposal`).
 */
export async function autoAcceptPlan(runId: string, business: Business, ideaIds: string[], now = new Date()): Promise<{ accepted: boolean; proposalId: string | null }> {
  const { tierFor, proposeAction } = await import("@/lib/ai/loop");
  if ((await tierFor("content.plan", business, { now })).tier < 4) return { accepted: false, proposalId: null };
  const r = await proposeAction({
    agentKey: "content_plan_writer", fn: "content.plan", business, subject: { type: "plan_run", id: runId }, source: "ai", effect: "internal",
    facts: { ideas: ideaIds.length }, payload: { runId, ideaIds }, why: "Вы разрешили ИИ принимать контент-план без вашего «Да».",
    risk: "low", reversible: true, dedupeKey: `plan:auto:${runId}`, now,
  });
  if (!r.autoExecute || !r.proposal) return { accepted: false, proposalId: r.proposal?.status === "pending" ? r.proposal.id : null };
  await acceptPlanIdeas(runId, ideaIds, true, null, null);
  await (await import("@/lib/ai/loop")).markExecuted(r.proposal.id, { type: "plan_runs", id: runId });
  return { accepted: true, proposalId: r.proposal.id };
}

/**
 * The weekly autopilot at level 3 (owner, 01.12: no SMM, the owner approves only finished posts in the bot): the whole proposal
 * becomes the plan without a plan card; a pending card of this run is withdrawn by the system. Returns the accepted ideas.
 */
export async function acceptRunBySystem(runId: string): Promise<number> {
  const ideas = await db().select({ id: schema.contentIdeas.id }).from(schema.contentIdeas).where(and(eq(schema.contentIdeas.planRunId, runId), eq(schema.contentIdeas.status, "new")));
  if (!ideas.length) return 0;
  const n = await acceptPlanIdeas(runId, ideas.map((i) => i.id), true, null, null);
  const [ap] = await db().select().from(schema.approvals).where(and(eq(schema.approvals.kind, "content.plan"), eq(schema.approvals.entityId, runId), eq(schema.approvals.status, "pending")));
  if (ap) {
    const { cancelApproval } = await import("@/lib/approvals/service");
    await withTx((tx) => cancelApproval(tx, ap.id, { kind: "system" }, "План принят автопилотом: одобряются готовые посты"));
  }
  return n;
}

/** What the rejection of a plan run took away, kept in `plan_runs.params.rejection` so «Вернуть план» brings back exactly that. */
export type PlanRejection = { at: string; status: "rejected" | "cancelled"; ideaIds: string[]; approvalId: string | null };
export const rejectionOf = (params: unknown): PlanRejection | null => {
  const r = (params as { rejection?: PlanRejection } | null)?.rejection;
  return r && Array.isArray(r.ideaIds) && typeof r.at === "string" ? r : null;
};

/**
 * Rejected / cancelled plan: proposals leave the plan but stay restorable (status `dropped`); the dropped ids are recorded on the run.
 * `approvalId` (the consumer of `approval.decided`): the drop happens only while that rejected card is still the run's latest card and
 * the run is still `done` — a plan restored by «Вернуть план» before the consumer ran (a new card exists) is never dropped again.
 */
export async function dropPlanIdeas(runId: string, status: "rejected" | "cancelled" = "rejected", approvalId: string | null = null): Promise<number> {
  return withTx(async (tx) => {
    const [run] = await tx.select().from(schema.planRuns).where(eq(schema.planRuns.id, runId)).for("update");
    if (!run || run.status !== "done") return 0;
    if (approvalId) {
      const [latest] = await tx.select({ id: schema.approvals.id }).from(schema.approvals)
        .where(and(eq(schema.approvals.kind, "content.plan"), eq(schema.approvals.entityId, runId))).orderBy(desc(schema.approvals.createdAt)).limit(1);
      if (latest && latest.id !== approvalId) return 0;
    }
    const now = new Date();
    const rows = await tx.update(schema.contentIdeas).set({ status: "dropped", used: true, updatedAt: now })
      .where(and(eq(schema.contentIdeas.planRunId, runId), eq(schema.contentIdeas.status, "new"))).returning({ id: schema.contentIdeas.id });
    const rejection: PlanRejection = { at: now.toISOString(), status, ideaIds: rows.map((r) => r.id), approvalId };
    await tx.update(schema.planRuns).set({ status, params: { ...(run.params as Record<string, unknown>), rejection } as never }).where(eq(schema.planRuns.id, runId));
    await mutate(tx, { entityType: "plan_run", entityId: runId, actor: { kind: "system" }, changes: { status: ["done", status], droppedIdeas: [0, rows.length] } });
    return rows.length;
  });
}

/**
 * Ideas of a rejected run that «Вернуть план» brings back: the ids recorded at the rejection (still `dropped`), or — for runs rejected
 * before the ids were recorded — the run's `dropped` ideas changed at or after the rejection moment (ideas dropped by hand earlier stay).
 */
export async function restorableIdeaIds(run: { id: string; params: unknown }, rejectedAt: Date | null, ex: Pick<ReturnType<typeof db>, "select"> = db()): Promise<string[]> {
  const rec = rejectionOf(run.params);
  const I = schema.contentIdeas;
  if (rec) {
    if (!rec.ideaIds.length) return [];
    const rows = await ex.select({ id: I.id }).from(I).where(and(inArray(I.id, rec.ideaIds), eq(I.planRunId, run.id), eq(I.status, "dropped")));
    return rows.map((r) => r.id);
  }
  if (!rejectedAt) return [];
  // the consumer drops a moment after the decision; one second of slack for clocks of the app and the database
  const since = new Date(rejectedAt.getTime() - 1000);
  const rows = await ex.select({ id: I.id }).from(I).where(and(eq(I.planRunId, run.id), eq(I.status, "dropped"), gte(I.updatedAt, since)));
  return rows.map((r) => r.id);
}
