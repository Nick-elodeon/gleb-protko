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
import { capSlots } from "./plan-count";
import { contentPlanWriter, contentIdeaGenerator, generatorBundle, forgetGeneratorBundle, windowFor, type PlanInput, type GeneratorInput } from "./agents";
import { restorableIdeaIds } from "./plan-run";
import { failStaleRuns, finishPlanBusiness, rotationFor, rotateIn, ctaOf, type PlanWindowFacts, type RunResult } from "./plan-data";
import { addDaysYmd, daysBetween, mondayOf, planReadiness, rotateWeek, selectIdeas, type Biz, type Chosen, type IdeaCandidate, type IdeaDraft, type PillarKey, type Readiness, type ScoreParts } from "./pure";
import type { IdeaFactsBundle } from "./idea-facts";
import { getBrand } from "@/lib/posts";
import { tr } from "@/i18n/core";
import { resolvePlanLanguage, type PlanLanguage } from "./plan-language";
import { contentIdeaGeneratorIe, contentIdeaAnalyst, contentIdeaJudge, type AnyGeneratorOutput, type GeneratorIeInput } from "./idea-engine-agents";
import { DEFAULT_IE_NETWORKS, enrichPlanIdeas, leaderFacts, normalizeNetworks, readPlanLeaders, type PlanLeader } from "./idea-engine";
import type { IdeaNetwork } from "../ie/taxonomy";
void contentPlanWriter; void contentIdeaGenerator; void contentIdeaGeneratorIe; void contentIdeaAnalyst; void contentIdeaJudge;

type PlanRun = typeof schema.planRuns.$inferSelect;
export const MAX_WEEKS = 4;
/**
 * `generator` (default since 2026-11-29): `content_idea_generator` per week, 3 candidates a slot, the code picks; when the model is
 * not available for the first week the old `content_plan_writer` path runs (a HumanStep + the rotation). `writer`: the old path only.
 */
export type PlanEngine = "generator" | "writer";
export type StartPlanInput = {
  businesses: Business[]; weeks?: number; /** any day: the window starts at max(this, today) */ from?: string; trial?: boolean; goal?: string; engine?: PlanEngine;
  /** Idea engine (unified plan: analysis, three scores, Facebook / Threads drafts). Only with `true` (the plan screen sends it); otherwise as before. */
  ie?: boolean; networks?: IdeaNetwork[];
  /** ONE output language of the whole plan run (SA `input.language`). Without it: the brand's default (lv for both brands). */
  language?: PlanLanguage;
  /** SA `audienceNotes`: who the plan is for and what matters when choosing (to the strategist as written). */
  audienceNotes?: string;
  /** SA «Идей» (3..16): the TOTAL number of ideas, split over the businesses by their free slots and spread over the period; without it every free slot is filled. */
  ideaCount?: number;
};
/** `ie` present = a unified-plan run (idea engine policy 2); runs created before it have none and behave exactly as before. */
export type PlanParams = { from: string; days: number; weeks: number; trial: boolean; goal: string; remainingWeeks: number; audienceNotes?: string; ideaCount?: number; /** output language of the whole run; runs created before it have none = the brand default */ language?: PlanLanguage; windows?: Record<string, unknown>; engine?: PlanEngine; ie?: { networks: IdeaNetwork[] } };

/** Stored plan notes are Russian (the owner's language), whoever starts the run. */
const tl = (key: string, params?: Record<string, string | number>) => tr("ru", key, params);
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
  const same = live.find((r) => (r.params as PlanParams).from === win.from && (!input.language || (r.params as PlanParams).language === input.language) && [...r.businesses].sort().join() === [...businesses].sort().join());
  if (same) return same;
  const remainingWeeks = trial ? Math.max(0, Math.min(MAX_WEEKS, Math.trunc(input.weeks ?? 2)) - 1) : 0;
  const engine = input.engine ?? "generator";
  // Opt-in: the plan screen asks for the unified plan; the weekly autopilot rule and old callers keep the plan exactly as before.
  const ie = engine === "generator" && input.ie === true ? { networks: input.networks ? normalizeNetworks(input.networks) : DEFAULT_IE_NETWORKS } : undefined;
  // ONE language per run: the chosen one, else the brand default (a person never has to choose; the autopilot never does)
  const language = resolvePlanLanguage(input.language, (await Promise.all(businesses.map((b) => getBrand(b).catch(() => null)))).flatMap((br) => (br?.defaultLanguages ?? []).slice(0, 1)));
  const params: PlanParams = { ...win, weeks: win.weeks, language, trial, goal: (input.goal ?? "").slice(0, 400), remainingWeeks, engine, ...(ie ? { ie } : {}),
    ...(input.audienceNotes?.trim() ? { audienceNotes: input.audienceNotes.trim().slice(0, 2400) } : {}),
    ...(input.ideaCount ? { ideaCount: Math.min(16, Math.max(3, Math.trunc(input.ideaCount))) } : {}) };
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
    // «Идей» is the total of the plan (SA): split over the businesses by their free slots, then spread evenly over the whole period
    const biz = run.businesses as Business[];
    const wins = new Map<Business, Awaited<ReturnType<typeof windowFor>>>();
    for (const business of biz) wins.set(business, await windowFor(id, business, p.from, p.days));
    const capped = p.ideaCount ? capSlots(biz.map((b) => wins.get(b)!.slots), p.ideaCount) : null;
    for (const [bi, business] of biz.entries()) {
      const w0 = wins.get(business)!;
      const w = capped && capped[bi]!.length < w0.slots.length ? { ...w0, slots: capped[bi]! } : w0;
      const language = resolvePlanLanguage(p.language, w.brand.language ? [w.brand.language] : []);
      if (!w.slots.length) { await finishPlanBusiness(id, business, [], "rotation", { rubrics: w.rubrics, note: w.skippedByRules?.length ? "Свободные слоты попали под ваши правила (например, «не в субботу»)." : "Все слоты окна уже заняты." }); continue; }
      if ((p.engine ?? "generator") === "generator" && p.ie && process.env.PLAN_SA_TWO_STEP !== "0") {
        // Social Assist's two-step plan (strategist → judge → select → rewrite → copywriter + blind check), sa/panel-plan.ts
        // SA reads floor(ideaCount / 4) leaders per plan (each one asks for 3 ideas); they go to the first call of the business
        const leaders = await readPlanLeaders(business, Math.max(1, Math.floor(w.slots.length / 4))).catch(() => [] as PlanLeader[]);
        const { planWindowSa } = await import("../sa/panel-plan");
        const r = await planWindowSa({ runId: id, business, w, from: p.from, days: p.days, goal: p.goal, audienceNotes: p.audienceNotes, networks: p.ie.networks, actor, leaders, language });
        if (r.filled) {
          const cta = ctaOf(w.brand);
          const rest = r.empty.length ? rotateIn(language, { business: business as Biz, rubrics: w.rubrics, slots: r.empty, history: w.history, usedTitles: new Set([...w.usedTitles, ...r.drafts.map((d) => d.title)]), cta }) : [];
          const note = [...r.notes, rest.length ? `${rest.length} слот(а) без годной идеи — заготовки ротации.` : r.empty.length ? tl("content.plan.emptySlotsOtherLanguage", { n: r.empty.length, lang: language.toUpperCase() }) : ""].filter(Boolean).join(" ") || undefined;
          await finishPlanBusiness(id, business, [...r.drafts, ...rest].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)), "ai", { rubrics: w.rubrics, note });
          continue;
        }
        // nothing usable (no key, budget, model failure): the rubric rotation, as SA leaves the old plan and says why
        await finishPlanBusiness(id, business, rotationFor(w), "rotation", { rubrics: w.rubrics, note: [r.notes.join(" ") || "ИИ не дал годного плана — заготовки ротации.", language !== "ru" ? tl("content.plan.rotationEmpty", { lang: language.toUpperCase() }) : ""].filter(Boolean).join(" ") });
        continue;
      }
      if ((p.engine ?? "generator") === "generator") {
        const leaders = p.ie ? await readPlanLeaders(business).catch(() => [] as PlanLeader[]) : [];
        const g = await generateWindow(id, business, w, p, actor, leaders);
        if (g) {
          let drafts = g.drafts, note = g.note;
          if (p.ie) {
            const pillarOf = (key: string) => w.rubrics.find((r) => r.key === key)?.pillar as IdeaDraft["pillar"] | undefined;
            const e = await enrichPlanIdeas(id, business, g.drafts, { networks: p.ie.networks, actor, leaders, pillarOf }).catch((err) => { console.error("[plan] idea engine", err); return null; });
            if (e) { drafts = e.drafts; note = [note, e.note].filter(Boolean).join(" ") || undefined; }
          }
          await finishPlanBusiness(id, business, drafts, "ai", { rubrics: w.rubrics, aiRunId: g.aiRunId, note });
          continue;
        }
      }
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
    if (p.ie?.networks.includes("threads")) await fillThreadsForRun(id, run.businesses as Business[], p);
  } catch (e) {
    await db().update(schema.planRuns).set({ status: "failed", error: (e instanceof UserError ? e.message : "Не удалось собрать план. Попробуйте ещё раз.").slice(0, 300), finishedAt: new Date() }).where(eq(schema.planRuns.id, id));
    console.error("[plan]", e);
  }
  const [out] = await db().select().from(schema.planRuns).where(eq(schema.planRuns.id, id));
  return out;
}

/**
 * Threads texts of the plan's weeks (`fillThreadsWeekForPlan`): ready texts in the plan's language, only for weeks whose Threads
 * feed is still empty. A model failure never fails the plan; the counts go to `params.threadsFilled` (not `result`: the approval card
 * fingerprint covers the result).
 */
/** A Threads week that the model does not finish in this time is left empty: the plan never hangs on it. */
const THREADS_FILL_MS = 150_000;
async function fillThreadsForRun(id: string, businesses: Business[], p: PlanParams): Promise<void> {
  const { fillThreadsWeekForPlan } = await import("./threads-week");
  const filled: Record<string, number> = {};
  const thisMonday = mondayOf(todayRiga());
  for (const business of businesses) {
    // Threads week follows the plan language (SA: the Threads channel of a plan is written in `input.language`)
    const language = resolvePlanLanguage(p.language, (await getBrand(business).catch(() => null))?.defaultLanguages);
    for (const wk of [...new Set(weeksOf(p.from, p.days).map((w) => mondayOf(w.from)))].filter((m) => m >= thisMonday)) {
      const n = await Promise.race([fillThreadsWeekForPlan(business, wk, language, p.goal), new Promise<number>((_, no) => setTimeout(() => no(new Error("timeout")), THREADS_FILL_MS).unref?.())]).catch((e) => { console.warn("[plan] threads week", business, wk, (e as Error).message); return 0; });
      filled[`${business}:${wk}`] = n;
    }
  }
  const [cur] = await db().select({ params: schema.planRuns.params }).from(schema.planRuns).where(eq(schema.planRuns.id, id));
  if (cur) await db().update(schema.planRuns).set({ params: { ...(cur.params as object), threadsFilled: filled } as never }).where(eq(schema.planRuns.id, id));
}

// ------------------------------------------------------------------ generator path

/** Weeks of a window (Monday-based), clipped to the window: the generator is called once per week. */
export function weeksOf(from: string, days: number): { from: string; days: number }[] {
  const end = addDaysYmd(from, days), out: { from: string; days: number }[] = [];
  for (let a = from; a < end;) {
    const b = addDaysYmd(mondayOf(a), 7) < end ? addDaysYmd(mondayOf(a), 7) : end;
    out.push({ from: a, days: daysBetween(a, b) });
    a = b;
  }
  return out;
}

const resolveMaterials = (c: IdeaCandidate, b: IdeaFactsBundle) => {
  const mats = c.materials.pool_ids.map((r) => b.pool[r]).filter(Boolean);
  return { pool_refs: c.materials.pool_ids, pool_ids: mats.map((m) => m!.materialId), asset_ids: mats.map((m) => m!.assetId).filter((x): x is string => !!x), shots_needed: c.materials.shots_needed.filter((x) => b.select.shots?.has(x)) };
};
/** Everything of a candidate that the idea keeps (also the shape of an alternative). */
export function ideaDetailsOf(c: IdeaCandidate, score: ScoreParts, b: IdeaFactsBundle) {
  return {
    title: c.title, hook: c.hook, cta: c.cta.text, cta_type: c.cta.type, why: c.why_it_works, rubric: c.rubric, language: c.language, angle: c.angle, hook_type: c.hook_type,
    format_plan: c.format_plan, caption_draft: c.caption_draft, evidence_refs: c.evidence_refs, effort: c.effort, materials: resolveMaterials(c, b),
    self_scores: c.self_scores, compliance_notes: c.compliance_notes, score: score.total, score_parts: score,
    // idea engine: a leader development keeps its link until the idea engine resolves it (`enrichPlanIdeas`)
    ...(c.lineage && c.lineage !== "none" && c.leader_ref ? { lineage: c.lineage, leader_ref: c.leader_ref } : {}),
  };
}
function draftOf(ch: Chosen, b: IdeaFactsBundle, w: PlanWindowFacts): IdeaDraft {
  const s = b.slots[ch.slot - 1]!;
  const c = ch.candidate;
  const rub = w.rubrics.find((r) => r.key === c.rubric);
  const { title: _t, hook: _h, cta: _c, why: _w, ...rest } = ideaDetailsOf(c, ch.score, b);
  return {
    date: s.date, time: s.time, format: s.format, rubric: c.rubric, pillar: (rub?.pillar ?? "experience") as PillarKey, title: c.title, hook: c.hook, cta: c.cta.text, why: c.why_it_works,
    source: "plan", placeholder: false,
    details: { ...rest, generator: "content_idea_generator", alternatives: ch.alternatives.map((a) => ideaDetailsOf(a.candidate, a.score, b)) },
  };
}

/** Slots per generator call: 3 candidates with a script each take ~3k output tokens per slot; a 6-slot week ran past the limit. */
export const SLOTS_PER_CALL = 3;

/** Weeks cut into runs of whole days with at most `max` slots each (a day with more slots than `max` stays one window). */
export function generatorWindows(weeks: { from: string; days: number }[], slotDates: string[], max = SLOTS_PER_CALL): { from: string; days: number }[] {
  const out: { from: string; days: number }[] = [];
  for (const wk of weeks) {
    let start = wk.from, len = 0, n = 0;
    for (let i = 0; i < wk.days; i++) {
      const day = addDaysYmd(wk.from, i);
      const k = slotDates.filter((d) => d === day).length;
      if (len > 0 && n + k > max) { out.push({ from: start, days: len }); start = day; len = 0; n = 0; }
      len++; n += k;
    }
    if (len > 0) out.push({ from: start, days: len });
  }
  return out;
}

/**
 * The window with `content_idea_generator`, week by week (rubric shares and dedup carry over). A week the model cannot do after
 * one repair attempt gets the rotation; null when the first week already fails (the caller takes the old path with a HumanStep).
 */
async function generateWindow(runId: string, business: Business, w: PlanWindowFacts, p: PlanParams, actor: Actor, leaders: PlanLeader[] = []): Promise<{ drafts: IdeaDraft[]; aiRunId: string; note?: string } | null> {
  const drafts: IdeaDraft[] = [];
  const priorRubrics: Record<string, number> = {};
  const priorTitles: string[] = [];
  const notes: string[] = [];
  let aiRunId: string | null = null;
  const cta = ctaOf(w.brand);
  // Idea engine runs use the versioned generator (V1 text + «Развитие лидера»); leaders go to the first call only (1 improved + 2 similar per leader).
  const agentKey = p.ie ? "content_idea_generator_ie" : "content_idea_generator";
  let leadersLeft = p.ie ? leaderFacts(leaders) : [];
  for (const wk of generatorWindows(weeksOf(p.from, p.days), w.slots.map((s) => s.date))) {
    if (!w.slots.some((s) => s.date >= wk.from && s.date < addDaysYmd(wk.from, wk.days))) continue;
    const base: GeneratorInput = { planRunId: runId, business, from: wk.from, days: wk.days, priorRubrics: { ...priorRubrics }, priorTitles: priorTitles.slice(-60) };
    const input: GeneratorInput | GeneratorIeInput = p.ie ? { ...base, leaders: leadersLeft } : base;
    leadersLeft = [];
    let r = await runAgent<typeof input, AnyGeneratorOutput>(agentKey, { type: "plan_run", id: runId }, input, actor, { business, idempotencyKey: `ideas:${runId}:${business}:${wk.from}`, noManualStep: true });
    if (r.mode !== "ai" && r.reason === "ai_failed" && r.issues?.length) {
      r = await runAgent<typeof input, AnyGeneratorOutput>(agentKey, { type: "plan_run", id: runId }, { ...input, repair: `Ответ отклонён: ${r.issues.slice(0, 5).join("; ")}. Исправь именно это.`.slice(0, 1500) }, actor,
        { business, idempotencyKey: `ideas:${runId}:${business}:${wk.from}:repair`, noManualStep: true });
    }
    let b: IdeaFactsBundle | null = null;
    let sel: ReturnType<typeof selectIdeas> | null = null;
    if (r.mode === "ai" && r.output) {
      b = await generatorBundle(input);
      sel = selectIdeas(r.output.candidates as IdeaCandidate[], b.select);
      if (!sel.chosen.length) sel = null;
    }
    if (!b || !sel) {
      if (!drafts.length && !aiRunId) { forgetGeneratorBundle(input); return null; }
      notes.push(`Неделя с ${wk.from}: ${r.reasonText ?? "ИИ не дал годных идей"} — ротация рубрик.`);
      const slots = w.slots.filter((s) => s.date >= wk.from && s.date < addDaysYmd(wk.from, wk.days));
      drafts.push(...rotateIn(w.brand.language, { business: business as Biz, rubrics: w.rubrics, slots, history: { ...w.history, ...priorRubrics }, usedTitles: new Set([...w.usedTitles, ...priorTitles]), cta }));
      continue;
    }
    aiRunId ??= r.runId;
    for (const ch of sel.chosen) {
      const d = draftOf(ch, b, w);
      drafts.push(d);
      priorRubrics[d.rubric] = (priorRubrics[d.rubric] ?? 0) + 1;
      priorTitles.push(`${d.title} ${d.hook}`.slice(0, 300));
    }
    if (sel.emptySlots.length) {
      const slots = sel.emptySlots.map((n) => b!.slots[n - 1]!).filter(Boolean);
      drafts.push(...rotateIn(w.brand.language, { business: business as Biz, rubrics: w.rubrics, slots, history: { ...w.history, ...priorRubrics }, usedTitles: new Set([...w.usedTitles, ...priorTitles]), cta }));
      notes.push(`Неделя с ${wk.from}: ${sel.emptySlots.length} слот(а) без годной идеи — заготовки ротации.`);
    }
    forgetGeneratorBundle(input);
  }
  if (!aiRunId) return null;
  return { drafts: drafts.sort((a, b2) => (a.date + a.time).localeCompare(b2.date + b2.time)), aiRunId, note: notes.join(" ") || undefined };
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

const SUPERSEDED = "Заменён новым планом";

/** The latest `content.plan` card of a run (any status). */
async function latestPlanApproval(runId: string) {
  const [ap] = await db().select().from(schema.approvals).where(and(eq(schema.approvals.kind, "content.plan"), eq(schema.approvals.entityId, runId))).orderBy(desc(schema.approvals.createdAt)).limit(1);
  return ap ?? null;
}

/** A later plan of the same businesses and week that is building, waiting or accepted: the rejected one must not come back over it. */
async function newerPlanOf(run: PlanRun): Promise<PlanRun | null> {
  const from = (run.params as PlanParams).from;
  const rows = await db().select().from(schema.planRuns).where(and(inArray(schema.planRuns.status, ["queued", "running", "done", "accepted"]), gte(schema.planRuns.createdAt, run.createdAt)));
  return rows.find((r) => r.id !== run.id && (r.params as PlanParams).from === from && [...r.businesses].sort().join() === [...run.businesses].sort().join()) ?? null;
}

/** The week of a run as dates (Monday of the first idea day … Sunday), for «План на 14.12 — 20.12». */
export function runWeekOf(run: { params: unknown }): { from: string; to: string } {
  const p = run.params as Partial<PlanParams>;
  const from = p.from ?? todayRiga();
  return { from, to: addDaysYmd(from, Math.max(1, p.days ?? 7) - 1) };
}

/** `newer`: a newer plan of that week exists — the old one is not offered back (the server refuses it too), the plate says why. */
export type RejectedPlan = { runId: string; businesses: Business[]; from: string; to: string; ideas: number; newer?: boolean };

/**
 * The latest plan the person rejected whose week has not ended and some of whose ideas are still among «Убранные»: the plan screen
 * shows «Прежний план на … отклонён · Вернуть план» on that week. Round 6: when a newer plan of that week exists the plate stays but
 * says «На эту неделю уже есть новый план» (`newer: true`) instead of offering «Вернуть план».
 */
export async function latestRejectedRun(s: Session, now = new Date()): Promise<RejectedPlan | null> {
  const today = ymd(now);
  const rows = await db().select().from(schema.planRuns).where(and(inArray(schema.planRuns.status, ["rejected", "cancelled"]), gte(schema.planRuns.createdAt, new Date(now.getTime() - 21 * 86_400_000))))
    .orderBy(desc(schema.planRuns.createdAt)).limit(10);
  for (const r of rows) {
    if (r.error === SUPERSEDED || !(r.businesses as Business[]).every((b) => s.businesses.includes(b))) continue;
    const week = runWeekOf(r);
    if (week.to < today) continue;
    const newer = !!(await newerPlanOf(r));
    const ap = await latestPlanApproval(r.id);
    const ids = await restorableIdeaIds(r, ap?.status === "rejected" ? ap.decidedAt : null);
    if (ids.length) return { runId: r.id, businesses: r.businesses as Business[], ...week, ideas: ids.length, ...(newer ? { newer: true } : {}) };
  }
  return null;
}

/**
 * «Вернуть план» (incident 14.12: one click on «Отклонить» dropped the whole week). Brings back exactly the ideas the rejection dropped
 * (status `new`, not used), sets the run back to `done` and puts a fresh `content.plan` card into «Решения» — the plan waits for a decision
 * again. Rights: `content.write` for every business of the run (like «Запросить снова»). Also works in the moment between the «Нет»
 * and the consumer that drops the ideas (the run is still `done`): then only the new card is requested and the consumer skips the run.
 */
export async function restoreRejectedPlan(s: Session, runId: string): Promise<{ restored: number; approvalId: string | null }> {
  const run = await getRun(s, runId);
  for (const b of run.businesses as Business[]) assertContent(s, "content.write", b);
  if (run.error === SUPERSEDED) throw new UserError("Этот план заменён новым планом той же недели: вернуть его нельзя.", 409);
  const ap = await latestPlanApproval(run.id);
  const early = run.status === "done" && ap?.status === "rejected";
  if (run.status === "done" && ap?.status === "pending") throw new UserError("План уже ждёт одобрения.", 409);
  if (!early && run.status !== "rejected" && run.status !== "cancelled") throw new UserError("Вернуть можно только отклонённый план.", 409);
  if (await newerPlanOf(run)) throw new UserError("На эту неделю уже собран новый план: старый не возвращаем поверх него.", 409);
  const rejectedAt = ap?.status === "rejected" ? ap.decidedAt : null;
  const restored = await withTx(async (tx) => {
    const [cur] = await tx.select().from(schema.planRuns).where(eq(schema.planRuns.id, run.id)).for("update");
    if (!cur) throw new NotFound("План не найден.");
    const isEarly = cur.status === "done";
    if (!isEarly && cur.status !== "rejected" && cur.status !== "cancelled") throw new UserError("Вернуть можно только отклонённый план.", 409);
    const ids = isEarly ? [] : await restorableIdeaIds(cur, rejectedAt, tx);
    if (!isEarly && !ids.length) throw new UserError("Нечего вернуть: идеи этого плана уже вернули по одной или удалили.", 409);
    const I = schema.contentIdeas;
    const rows = ids.length ? await tx.update(I).set({ status: "new", used: false, updatedAt: new Date() }).where(and(inArray(I.id, ids), eq(I.planRunId, cur.id), eq(I.status, "dropped"))).returning({ id: I.id }) : [];
    for (const r of rows) await mutate(tx, { entityType: "content_idea", entityId: r.id, actor: userActor(s.userId), changes: { status: ["dropped", "new"] } });
    const { rejection: _r, ...params } = cur.params as Record<string, unknown>;
    await tx.update(schema.planRuns).set({ status: "done", params: { ...params, restored: { at: new Date().toISOString(), by: s.userId, ideaIds: rows.map((r) => r.id) } } as never }).where(eq(schema.planRuns.id, cur.id));
    await mutate(tx, { entityType: "plan_run", entityId: cur.id, actor: userActor(s.userId), changes: { status: [cur.status, "done"], restoredIdeas: [0, rows.length] } });
    return rows.length;
  });
  // after the commit: the card's version is read from the committed run (status `done`), so «Одобрить» on it is never «stale»
  const { requestPlanCard } = await import("./plan-data");
  await requestPlanCard(run.id);
  const fresh = await latestPlanApproval(run.id);
  return { restored, approvalId: fresh?.status === "pending" ? fresh.id : null };
}

export async function planReadinessOf(business: Business): Promise<Readiness> {
  const b = await getBrand(business);
  return planReadiness({ tone: b.tone, forbiddenClaims: b.forbiddenClaims, postingSlots: b.postingSlots, ctas: b.ctas as Record<string, string>, about: b.about, nicheKeywords: b.nicheKeywords });
}
