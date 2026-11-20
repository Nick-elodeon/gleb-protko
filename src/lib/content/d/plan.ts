/**
 * «Собрать неделю» (SPEC §5D, SOCIAL-ASSIST-PORT F15): start a run, build the plan with the AI planner or — with no key — the
 * rubric rotation, put ONE `content.plan` card into «Решения». The run lives in `plan_runs`, so leaving the page loses nothing.
 * «Пробная неделя → остальные»: a trial run plans one week; after it is accepted the rest is a new run from the next week.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { UserError, NotFound } from "@/lib/crm/errors";
import { runAgent } from "@/lib/ai";
import { cancelApproval } from "@/lib/approvals/service";
import { mutate, userActor, withTx, type Actor } from "@/lib/mutate";
import { ymd } from "@/lib/time";
import { assertContent } from "./access";
import { contentPlanWriter, windowFor, type PlanInput } from "./agents";
import { failStaleRuns, finishPlanBusiness, rotationFor, type RunResult } from "./plan-data";
import { addDaysYmd, daysBetween, mondayOf, planReadiness, type Readiness } from "./pure";
import { getBrand } from "@/lib/posts";
void contentPlanWriter;

type PlanRun = typeof schema.planRuns.$inferSelect;
export const MAX_WEEKS = 4;
export type StartPlanInput = { businesses: Business[]; weeks?: number; /** any day: the window starts at max(this, today) */ from?: string; trial?: boolean; goal?: string };
export type PlanParams = { from: string; days: number; weeks: number; trial: boolean; goal: string; remainingWeeks: number; windows?: Record<string, unknown> };

const todayRiga = () => ymd(new Date());

/** Window of a run: from the chosen day (not before today) to the end of the last week. */
export function planWindowOf(o: { from?: string; weeks?: number }, today = todayRiga()): { from: string; days: number; weeks: number } {
  const weeks = Math.min(MAX_WEEKS, Math.max(1, Math.trunc(o.weeks ?? 1)));
  const wd = new Date(`${today}T00:00:00Z`).getUTCDay();
  // Default: the coming Monday (today when today is Monday). A chosen day in the past starts today.
  const chosen = o.from && /^\d{4}-\d{2}-\d{2}$/.test(o.from) ? o.from : wd === 1 ? today : addDaysYmd(mondayOf(today), 7);
  const from = chosen < today ? today : chosen;
  return { from, days: daysBetween(from, addDaysYmd(mondayOf(from), weeks * 7)), weeks };
}

/** `s` null = the autopilot rule (system): no person, the plan card goes to the owner. */
export async function startPlanRun(s: Session | null, input: StartPlanInput): Promise<PlanRun> {
  const businesses = [...new Set(input.businesses)].filter((b) => !s || s.businesses.includes(b));
  if (!businesses.length) throw new UserError("Выберите бизнес, для которого собираем план.");
  if (s) for (const b of businesses) assertContent(s, "content.write", b);
  const trial = input.trial === true;
  const win = planWindowOf({ from: input.from, weeks: trial ? 1 : input.weeks });
  // The same window is already being built: show it instead of starting (and paying for) a second run.
  const live = await db().select().from(schema.planRuns).where(and(inArray(schema.planRuns.status, ["queued", "running"]), gte(schema.planRuns.createdAt, new Date(Date.now() - 15 * 60_000))));
  const same = live.find((r) => (r.params as PlanParams).from === win.from && [...r.businesses].sort().join() === [...businesses].sort().join());
  if (same) return same;
  const remainingWeeks = trial ? Math.max(0, Math.min(MAX_WEEKS, Math.trunc(input.weeks ?? 2)) - 1) : 0;
  const params: PlanParams = { ...win, weeks: win.weeks, trial, goal: (input.goal ?? "").slice(0, 400), remainingWeeks };
  const run = await withTx(async (tx) => {
    const [row] = await tx.insert(schema.planRuns).values({ businesses, params: params as never, status: "queued", createdBy: s?.userId ?? null }).returning();
    await mutate(tx, { entityType: "plan_run", entityId: row.id, action: "create", actor: userActor(s?.userId), changes: { businesses: [null, businesses.join(",")], from: [null, win.from] } });
    return row;
  });
  await supersede(run, params);
  return run;
}

/** An earlier proposal of the same businesses and start that nobody decided is replaced by the new one (no stacked cards). */
async function supersede(run: PlanRun, params: PlanParams) {
  const old = await db().select().from(schema.planRuns).where(and(eq(schema.planRuns.status, "done"), sql`${schema.planRuns.id} <> ${run.id}`));
  for (const o of old) {
    if ((o.params as PlanParams).from !== params.from || [...o.businesses].sort().join() !== [...run.businesses].sort().join()) continue;
    const [ap] = await db().select().from(schema.approvals).where(and(eq(schema.approvals.kind, "content.plan"), eq(schema.approvals.entityId, o.id), eq(schema.approvals.status, "pending")));
    if (!ap) continue;
    await withTx(async (tx) => {
      await cancelApproval(tx, ap.id, { kind: "system" }, "Заменён новым планом");
      await tx.update(schema.contentIdeas).set({ status: "dropped", used: true, updatedAt: new Date() }).where(and(eq(schema.contentIdeas.planRunId, o.id), eq(schema.contentIdeas.status, "new")));
      await tx.update(schema.planRuns).set({ status: "rejected", error: "Заменён новым планом" }).where(eq(schema.planRuns.id, o.id));
    });
  }
}

/** Build the plan (AI or rotation). Never throws for a model failure: the rotation is the answer then. */
export async function executePlanRun(id: string, actor: Actor): Promise<PlanRun> {
  const [run] = await db().select().from(schema.planRuns).where(eq(schema.planRuns.id, id));
  if (!run) throw new NotFound("План не найден.");
  if (run.status !== "queued") return run;
  await db().update(schema.planRuns).set({ status: "running" }).where(and(eq(schema.planRuns.id, id), eq(schema.planRuns.status, "queued")));
  const p = run.params as PlanParams;
  try {
    for (const business of run.businesses as Business[]) {
      const w = await windowFor(id, business, p.from, p.days);
      if (!w.slots.length) { await finishPlanBusiness(id, business, [], "rotation", { rubrics: w.rubrics, note: w.skippedByRules?.length ? "Свободные слоты попали под ваши правила (например, «не в субботу»)." : "Все слоты окна уже заняты." }); continue; }
      const input: PlanInput = { planRunId: id, business, from: p.from, days: p.days };
      const r = await runAgent("content_plan_writer", { type: "plan_run", id }, input, actor, { business, idempotencyKey: `plan:${id}:${business}` });
      if (r.mode === "ai") continue;
      // No key, paused, over budget, model error or checks failed: the person gets a HumanStep, the screen gets the rotation.
      await finishPlanBusiness(id, business, rotationFor(w), "rotation", { rubrics: w.rubrics, note: r.reasonText, aiRunId: r.runId });
      if (r.aiStepTaskId) {
        // In `params`, not in `result`: the approval card's fingerprint covers the result, and a later write there would make the card «устарел».
        const [cur] = await db().select().from(schema.planRuns).where(eq(schema.planRuns.id, id));
        const prm = cur.params as PlanParams & { humanSteps?: Record<string, string> };
        await db().update(schema.planRuns).set({ params: { ...prm, humanSteps: { ...(prm.humanSteps ?? {}), [business]: r.aiStepTaskId } } as never }).where(eq(schema.planRuns.id, id));
      }
    }
  } catch (e) {
    await db().update(schema.planRuns).set({ status: "failed", error: (e instanceof UserError ? e.message : "Не удалось собрать план. Попробуйте ещё раз.").slice(0, 300), finishedAt: new Date() }).where(eq(schema.planRuns.id, id));
    console.error("[plan]", e);
  }
  const [out] = await db().select().from(schema.planRuns).where(eq(schema.planRuns.id, id));
  return out;
}

/** Start and run in the background (the request returns at once; the screen polls the run). */
export async function startAndRunPlan(s: Session, input: StartPlanInput): Promise<PlanRun> {
  const run = await startPlanRun(s, input);
  if (run.status === "queued") void executePlanRun(run.id, userActor(s.userId)).catch((e) => console.error("[plan]", e));
  return run;
}

export async function getRun(s: Session, id: string): Promise<PlanRun> {
  const [run] = await db().select().from(schema.planRuns).where(eq(schema.planRuns.id, id));
  if (!run || !(run.businesses as Business[]).every((b) => s.businesses.includes(b))) throw new NotFound("План не найден.");
  return run;
}

export type RunView = { run: PlanRun; ideas: (typeof schema.contentIdeas.$inferSelect)[]; approvalId: string | null; approvalStatus: string | null };
export async function runView(s: Session, id: string): Promise<RunView> {
  const run = await getRun(s, id);
  const ideas = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.planRunId, id)).orderBy(sql`${schema.contentIdeas.plannedAt} asc nulls last`);
  const [ap] = await db().select({ id: schema.approvals.id, status: schema.approvals.status }).from(schema.approvals)
    .where(and(eq(schema.approvals.kind, "content.plan"), eq(schema.approvals.entityId, id))).orderBy(desc(schema.approvals.createdAt)).limit(1);
  return { run, ideas, approvalId: ap?.id ?? null, approvalStatus: ap?.status ?? null };
}

/** The latest run of the person's businesses that is still open (building, or waiting for a decision) — for «вернуться на страницу». */
export async function latestOpenRun(s: Session): Promise<RunView | null> {
  const rows = await db().select().from(schema.planRuns).where(inArray(schema.planRuns.status, ["queued", "running", "done", "failed"])).orderBy(desc(schema.planRuns.createdAt)).limit(10);
  await failStaleRuns();
  for (const r of rows) {
    if (!(r.businesses as Business[]).every((b) => s.businesses.includes(b))) continue;
    const v = await runView(s, r.id);
    if (r.status === "done" && v.approvalStatus !== "pending") continue;
    if (r.status === "failed" && Date.now() - r.createdAt.getTime() > 24 * 3_600_000) continue;
    return v;
  }
  return null;
}

/** Ask for the decision again (the first card expired or was snoozed away). */
export async function reRequestPlan(s: Session, id: string): Promise<void> {
  const run = await getRun(s, id);
  for (const b of run.businesses as Business[]) assertContent(s, "content.write", b);
  if (run.status !== "done") throw new UserError("План ещё собирается или уже решён.", 409);
  const { requestPlanCard } = await import("./plan-data");
  await requestPlanCard(id);
}

export async function planReadinessOf(business: Business): Promise<Readiness> {
  const b = await getBrand(business);
  return planReadiness({ tone: b.tone, forbiddenClaims: b.forbiddenClaims, postingSlots: b.postingSlots, ctas: b.ctas as Record<string, string>, about: b.about, nicheKeywords: b.nicheKeywords });
}
