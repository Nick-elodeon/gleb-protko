/**
 * Round 8 (owner 14.12): «Предложения ИИ на неделю» — the plan run's proposals live in their own block under the calendar, never in the
 * calendar grid. The calendar shows only what is accepted (planned ideas, posts).
 *
 *   a proposal  ⇔  an idea of a plan run (`plan_run_id`) with status `new` while that run is still open (`done`: built, not decided)
 *
 * «Взять в план» accepts ONE proposal without approving the whole plan (the same per-idea step as the plan «Да», `markIdeaAccepted`);
 * «Убрать» drops one (restorable: it comes back as a proposal while the plan is open). When nothing is left to decide the plan card
 * of «Ждут вас» is closed: approved when something was taken (the card's own execution accepts nothing more and marks the run accepted),
 * rejected when everything was dropped (the run records the dropped ideas, so «Вернуть план» brings them back). AUTO_DRAFTS_OFF holds:
 * no post is made by itself. Rights: the same as deciding the plan card (owner or a person who may decide it; without a card —
 * `content.write` of every business of the run and the right to approve). Every change is audited.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { UserError, NotFound } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { isPlanIdea } from "@/lib/content/plan-ideas";
import { assertContent } from "./access";
import { markIdeaAccepted, type PlanRejection } from "./plan-run";
import { getIdea } from "./ideas";
import { t as tl } from "@/i18n";

type Idea = typeof schema.contentIdeas.$inferSelect;
type Run = typeof schema.planRuns.$inferSelect;
const I = schema.contentIdeas, R = schema.planRuns, A = schema.approvals;

/** Pure: is this idea a proposal of an open run (`openRuns`: ids of runs with status `done`)? */
export const isOpenProposal = (row: { status: string; planRunId?: string | null }, openRuns: ReadonlySet<string>): boolean =>
  row.status === "new" && !!row.planRunId && openRuns.has(row.planRunId);

/** The runs among `ids` that are still open (built, not decided). */
export async function openRunIdsOf(ids: readonly (string | null | undefined)[]): Promise<Set<string>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Set();
  const rows = await db().select({ id: R.id }).from(R).where(and(inArray(R.id, list), eq(R.status, "done")));
  return new Set(rows.map((r) => r.id));
}

export type ProposalRunInfo = {
  runId: string; businesses: Business[]; from: string; days: number; trial: boolean; remainingWeeks: number;
  approvalId: string | null; approvalStatus: string | null;
  perBusiness: { business: string; mode: string; note?: string }[];
};

/** Every open run of the person's businesses (newest first) and their proposals (oldest date first). */
export async function listProposals(s: Session): Promise<{ runs: ProposalRunInfo[]; ideas: Idea[] }> {
  const rows = await db().select().from(R).where(eq(R.status, "done")).orderBy(desc(R.createdAt)).limit(20);
  const mine = rows.filter((r) => (r.businesses as Business[]).every((b) => s.businesses.includes(b)));
  if (!mine.length) return { runs: [], ideas: [] };
  const ids = mine.map((r) => r.id);
  const ideas = (await db().select().from(I).where(and(inArray(I.planRunId, ids), eq(I.status, "new"))).orderBy(sql`${I.plannedAt} asc nulls last`)).filter(isPlanIdea);
  const cards = await db().select({ id: A.id, status: A.status, entityId: A.entityId, createdAt: A.createdAt }).from(A)
    .where(and(eq(A.kind, "content.plan"), inArray(A.entityId, ids))).orderBy(desc(A.createdAt));
  // a run whose card was just rejected elsewhere («Ждут вас» → Нет) is decided, even before the consumer drops its ideas
  const rejectedCard = (id: string) => cards.find((c) => c.entityId === id)?.status === "rejected";
  const runs = mine.filter((r) => !rejectedCard(r.id) && ideas.some((i) => i.planRunId === r.id)).map((r): ProposalRunInfo => {
    const p = (r.params ?? {}) as { from?: string; days?: number; trial?: boolean; remainingWeeks?: number };
    const ap = cards.find((c) => c.entityId === r.id);
    const per = ((r.result as { perBusiness?: Record<string, { mode: string; note?: string }> } | null)?.perBusiness) ?? {};
    return {
      runId: r.id, businesses: r.businesses as Business[], from: p.from ?? "", days: p.days ?? 7, trial: !!p.trial, remainingWeeks: p.remainingWeeks ?? 0,
      approvalId: ap?.id ?? null, approvalStatus: ap?.status ?? null,
      perBusiness: Object.entries(per).map(([business, v]) => ({ business, mode: v.mode, ...(v.note ? { note: v.note } : {}) })),
    };
  });
  return { runs, ideas: ideas.filter((i) => runs.some((r) => r.runId === i.planRunId)) };
}

async function pendingCard(runId: string) {
  const [ap] = await db().select().from(A).where(and(eq(A.kind, "content.plan"), eq(A.entityId, runId))).orderBy(desc(A.createdAt)).limit(1);
  return ap && ap.status === "pending" ? ap : null;
}

async function openRun(s: Session, runId: string): Promise<Run> {
  const [run] = await db().select().from(R).where(eq(R.id, runId));
  if (!run || !(run.businesses as Business[]).every((b) => s.businesses.includes(b))) throw new NotFound(tl("content.proposals.err.notFound"));
  if (run.status !== "done") throw new UserError(tl("content.proposals.err.decided"), 409);
  return run;
}

/** The rights of the plan decision: whoever may decide the plan card; without a card, `content.write` of the run's businesses + the right to approve. */
async function assertMayDecidePlan(s: Session, run: Run): Promise<void> {
  const ap = await pendingCard(run.id);
  if (ap) {
    const { assertMayHandle } = await import("@/lib/approvals/service");
    await assertMayHandle(ap, s.userId);
    return;
  }
  for (const b of run.businesses as Business[]) assertContent(s, "content.write", b);
  if (s.role !== "owner" && !s.flags?.approve) throw new UserError(tl("content.proposals.err.rights"), 403);
}

async function proposalOf(s: Session, id: string): Promise<{ idea: Idea; run: Run }> {
  const idea = await getIdea(s, id);
  if (!idea.planRunId || idea.status !== "new") throw new UserError(tl("content.proposals.err.notProposal"), 409);
  return { idea, run: await openRun(s, idea.planRunId) };
}

export type Closed = null | "approved" | "rejected";

/**
 * Nothing left to decide in the run: close its card. Something was taken → the card is approved (its execution accepts what is still
 * `new` — nothing — and marks the run accepted). Everything was dropped → the run is rejected with the dropped ideas recorded
 * («Вернуть план» brings them back), then the card is rejected (the consumer finds the run decided and drops nothing).
 */
async function closeIfSettled(s: Session, runId: string): Promise<Closed> {
  const left = (await db().select({ id: I.id, status: I.status, source: I.source, details: I.details }).from(I).where(and(eq(I.planRunId, runId), eq(I.status, "new")))).filter(isPlanIdea);
  if (left.length) return null;
  const taken = await db().select({ id: I.id }).from(I).where(and(eq(I.planRunId, runId), inArray(I.status, ["planned", "in_work", "done"]))).limit(1);
  const ap = await pendingCard(runId);
  const { decide } = await import("@/lib/approvals/service");
  if (taken.length) {
    if (ap) {
      const r = await decide(s, ap.id, "approve", { comment: tl("content.proposals.closedApproved") });
      if (r.outcome === "approved") return "approved";
    }
    await withTx(async (tx) => {
      const [cur] = await tx.select().from(R).where(eq(R.id, runId)).for("update");
      if (!cur || cur.status !== "done") return;
      await tx.update(R).set({ status: "accepted", finishedAt: new Date() }).where(eq(R.id, runId));
      await mutate(tx, { entityType: "plan_run", entityId: runId, actor: userActor(s.userId), changes: { status: ["done", "accepted"] } });
    });
    return "approved";
  }
  // everything dropped: the run is rejected and remembers what «Вернуть план» brings back
  const dropped = await db().select({ id: I.id }).from(I).where(and(eq(I.planRunId, runId), eq(I.status, "dropped")));
  const decidedAt = new Date();
  const closed = await withTx(async (tx) => {
    const [cur] = await tx.select().from(R).where(eq(R.id, runId)).for("update");
    if (!cur || cur.status !== "done") return false;
    const rejection: PlanRejection = { at: decidedAt.toISOString(), status: "rejected", ideaIds: dropped.map((d) => d.id), approvalId: ap?.id ?? null };
    await tx.update(R).set({ status: "rejected", params: { ...(cur.params as Record<string, unknown>), rejection } as never }).where(eq(R.id, runId));
    await mutate(tx, { entityType: "plan_run", entityId: runId, actor: userActor(s.userId), changes: { status: ["done", "rejected"], droppedIdeas: [0, dropped.length] } });
    return true;
  });
  if (closed && ap) await decide(s, ap.id, "reject", { comment: tl("content.proposals.droppedLast") }).catch((e) => console.warn("[plan] close card", (e as Error).message));
  return closed ? "rejected" : null;
}

const RIGA = "Europe/Riga";
const rigaParts = (d: Date) => {
  const [date, time] = new Intl.DateTimeFormat("sv-SE", { timeZone: RIGA, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d).split(" ");
  return { date: date!, time: (time ?? "").slice(0, 5) };
};

/**
 * Round 9: a proposal whose time has passed is never put in the plan on that time. A feed idea goes to the business's nearest free posting
 * slot (`nextSlot`: the brand's slots, held posts and the owner's rules); a Threads text keeps its hour on the nearest day still ahead.
 */
export async function laterTimeFor(idea: Pick<Idea, "plannedAt" | "format" | "business" | "source">, now = new Date()): Promise<Date | null> {
  if (!idea.plannedAt || idea.plannedAt.getTime() > now.getTime()) return null;
  if (idea.source !== "threads" && idea.business) {
    const { nextSlot } = await import("@/lib/posts");
    const at = await nextSlot(idea.format, now, idea.business as Business).catch(() => null);
    if (at && at.getTime() > now.getTime()) return at;
  }
  let at = new Date(idea.plannedAt);
  while (at.getTime() <= now.getTime()) at = new Date(at.getTime() + 86_400_000);
  return at;
}

/** «Взять в план» of one or several proposals (one run or several): each becomes a planned idea; finished runs close their card. */
export async function acceptProposals(s: Session, ids: string[], now = new Date()): Promise<{ accepted: number; closed: Record<string, Closed>; moved: { id: string; date: string; time: string }[] }> {
  const items = await Promise.all([...new Set(ids)].map((id) => proposalOf(s, id)));
  const runs = new Map(items.map((x) => [x.run.id, x.run]));
  for (const run of runs.values()) await assertMayDecidePlan(s, run);
  let accepted = 0;
  const moved: { id: string; date: string; time: string }[] = [];
  for (const { idea } of items) {
    const later = await laterTimeFor(idea, now);
    const ok = await withTx(async (tx) => {
      if (!(await markIdeaAccepted(tx, idea.id, s.userId, "plan.accept_one"))) return false;
      if (later) {
        await tx.update(I).set({ plannedAt: later, updatedAt: new Date() }).where(eq(I.id, idea.id));
        await mutate(tx, { entityType: "content_idea", entityId: idea.id, actor: userActor(s.userId), changes: { plannedAt: [idea.plannedAt?.toISOString() ?? null, later.toISOString()], via: [null, "plan.accept_past"] } });
      }
      return true;
    });
    if (!ok) continue;
    accepted++;
    if (later) moved.push({ id: idea.id, ...rigaParts(later) });
  }
  const closed: Record<string, Closed> = {};
  for (const runId of runs.keys()) closed[runId] = await closeIfSettled(s, runId);
  return { accepted, closed, moved };
}

/**
 * «Отклонить все…» (with its confirmation): the plan card is rejected and the run's proposals are dropped at once (restorable — the toast
 * «Отменить» and «Вернуть план» bring back exactly them). The consumer of the rejection then finds the run decided and does nothing.
 */
export async function rejectRun(s: Session, runId: string): Promise<{ dropped: number }> {
  const run = await openRun(s, runId);
  await assertMayDecidePlan(s, run);
  const ap = await pendingCard(runId);
  if (ap) {
    const { decide } = await import("@/lib/approvals/service");
    await decide(s, ap.id, "reject");
  }
  const { dropPlanIdeas } = await import("./plan-run");
  return { dropped: await dropPlanIdeas(runId, "rejected", ap?.id ?? null) };
}

/** «Убрать» one proposal: it leaves the block (restorable — it comes back as a proposal while the plan is open). */
export async function dropProposal(s: Session, id: string): Promise<{ idea: Idea; closed: Closed; runId: string }> {
  const { idea, run } = await proposalOf(s, id);
  await assertMayDecidePlan(s, run);
  const row = await withTx(async (tx) => {
    const [r] = await tx.update(I).set({ status: "dropped", used: true, updatedAt: new Date() }).where(and(eq(I.id, idea.id), eq(I.status, "new"))).returning();
    if (!r) throw new UserError(tl("content.proposals.err.notProposal"), 409);
    await mutate(tx, { entityType: "content_idea", entityId: idea.id, actor: userActor(s.userId), changes: { status: ["new", "dropped"], via: [null, "plan.drop_one"] } });
    return r;
  });
  return { idea: row, closed: await closeIfSettled(s, run.id), runId: run.id };
}

/**
 * Round 8: the plan card of «Ждут вас» says what waits — «Предложения ИИ: 13 на пн 14 дек — вс 20 дек» and «8 для Instagram/Facebook и
 * 5 для Threads» — counted live from the run's proposals (what the block under the calendar shows), not from the stored card text.
 */
export async function planCardLabels(rows: readonly { id: string; kind: string; status: string; entityId: string | null }[]): Promise<Map<string, { title: string; summary: string }>> {
  const out = new Map<string, { title: string; summary: string }>();
  const mine = rows.filter((r) => r.kind === "content.plan" && r.status === "pending" && r.entityId && /^[0-9a-f-]{36}$/i.test(r.entityId));
  if (!mine.length) return out;
  const runIds = [...new Set(mine.map((r) => r.entityId!))];
  const runs = await db().select({ id: R.id, params: R.params }).from(R).where(inArray(R.id, runIds));
  const ideas = (await db().select({ planRunId: I.planRunId, status: I.status, source: I.source, details: I.details }).from(I).where(and(inArray(I.planRunId, runIds), eq(I.status, "new")))).filter(isPlanIdea);
  const { labelYmd, addDaysYmd } = await import("./pure");
  for (const a of mine) {
    const run = runs.find((r) => r.id === a.entityId);
    const list = ideas.filter((i) => i.planRunId === a.entityId);
    if (!run || !list.length) continue;
    const p = (run.params ?? {}) as { from?: string; days?: number };
    if (!p.from || !/^\d{4}-\d{2}-\d{2}$/.test(p.from)) continue;
    const to = addDaysYmd(p.from, Math.max(1, p.days ?? 7) - 1);
    const threads = list.filter((i) => i.source === "threads").length;
    out.set(a.id, {
      title: tl("decisions.planCard.title", { n: list.length, from: labelYmd(p.from), to: labelYmd(to) }),
      summary: threads ? tl("decisions.planCard.split", { feed: list.length - threads, threads }) : tl("decisions.planCard.feedOnly", { n: list.length }),
    });
  }
  return out;
}

/**
 * Round 8: the two short lists under the proposals — «Идеи без даты» (the person's ideas without a day; they are in no calendar cell)
 * and «Убранные идеи» (the last 12 dropped, «Вернуть»). Proposals of open plans are in neither.
 */
export async function sideIdeas(s: Session): Promise<{ undated: Idea[]; dropped: Idea[] }> {
  const { listIdeas } = await import("./ideas");
  const news = await listIdeas(s, { statuses: ["new"], limit: 400 });
  const open = await openRunIdsOf(news.map((i) => i.planRunId));
  const undated = news.filter((i) => !i.plannedAt && !isOpenProposal(i, open) && i.source !== "threads");
  const dropped = (await listIdeas(s, { statuses: ["dropped"], limit: 400 })).sort((a, b) => (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0)).slice(0, 12);
  return { undated, dropped };
}
