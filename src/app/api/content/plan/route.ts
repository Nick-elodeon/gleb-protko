import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { dSession } from "../_d";
import { getIdea, ideaView, ideaViewsWithPosts, listIdeas, createIdea, updateIdea, moveIdea, setIdeaUsed, dropIdea, restoreIdea, deleteIdea, ideaToDraft, ideaToLab, replaceIdea } from "@/lib/content/d/ideas";
import { startAndRunPlan, latestOpenRun, latestRejectedRun, runView, reRequestPlan, restoreRejectedPlan, planReadinessOf, MAX_WEEKS } from "@/lib/content/d/plan";
import { loadRubrics } from "@/lib/content/d/plan-data";
import { normalizeRubrics } from "@/lib/content/d/pure";
import { setSetting } from "@/lib/settings";
import { assertContent, assertScope } from "@/lib/content/d/access";
import type { Business } from "@/lib/db/schema";
import { ANALYSE_MAX, requestIdeaAnalysis } from "@/lib/content/d/idea-analyse";
import { threadsFromIdea } from "@/lib/content/d/threads-from-idea";
import { UserError } from "@/lib/crm/errors";
import { acceptProposals, dropProposal, rejectRun, listProposals, openRunIdsOf, sideIdeas } from "@/lib/content/d/plan-proposals";

const Biz = z.enum(["polar", "homestory"]);
const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Fmt = z.enum(["post", "carousel", "reel", "story"]);

/**
 * GET /api/content/plan?from=&to=&status=&run=  — ideas of the person's businesses; `run=open` the latest open plan run (+ `rejected`: the
 * latest rejected plan that «Вернуть план» can still bring back, or null), `run=<id>` one run; `proposals=1` (round 8) the open runs and their
 * proposals for the block «Предложения ИИ» under the calendar (+ the building / failed run and the rejected plan).
 */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.plan");
  const q = new URL(req.url).searchParams;
  const run = q.get("run");
  // one idea (the «Разобрать идею» button outside the plan polls it)
  const one = q.get("id");
  if (one) return json({ idea: ideaView(await getIdea(s, one)) });
  const rv = (v: Awaited<ReturnType<typeof runView>> | null) => (v ? { ...v, ideas: v.ideas.map(ideaView) } : null);
  if (run === "open") return json({ run: rv(await latestOpenRun(s)), rejected: await latestRejectedRun(s) });
  if (q.get("proposals") === "1") {
    const [p, open, rejected] = await Promise.all([listProposals(s), latestOpenRun(s), latestRejectedRun(s)]);
    return json({ runs: p.runs, ideas: await ideaViewsWithPosts(p.ideas), open: rv(open), rejected });
  }
  if (q.get("side") === "1") {
    const side = await sideIdeas(s);
    return json({ undated: await ideaViewsWithPosts(side.undated), dropped: side.dropped.map(ideaView) });
  }
  if (run) return json({ run: rv(await runView(s, run)) });
  const business = q.get("business");
  const from = q.get("from"), to = q.get("to");
  const ideas = await listIdeas(s, {
    businesses: business === "polar" || business === "homestory" ? [business] : undefined,
    statuses: q.get("status")?.split(",").filter(Boolean), from: from ? new Date(`${from}T00:00:00Z`) : undefined, to: to ? new Date(`${to}T23:59:59Z`) : undefined, q: q.get("q") ?? undefined,
    // round 3: the board reads ALL ideas (oldest first): at 300 the current weeks were cut off once the history grew — the calendar reads up to 1000
    limit: 1000,
  });
  return json({ ideas: await ideaViewsWithPosts(ideas) });
});

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), title: z.string().trim().min(1, "Напишите тему").max(200), business: Biz, format: Fmt.optional(), pillar: z.string().optional(), hook: z.string().max(400).optional(), cta: z.string().max(200).optional(), date: Ymd.nullable().optional(), time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(), /** the calendar «+» of an hour: the time of day is the person's own choice */ timeSet: z.boolean().optional() }),
  z.object({ action: z.literal("update"), id: z.string().uuid(), title: z.string().trim().min(1).max(200).optional(), format: Fmt.optional(), pillar: z.string().optional(), hook: z.string().max(400).optional(), cta: z.string().max(200).optional(), date: Ymd.nullable().optional(), time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(), business: Biz.optional() }),
  z.object({ action: z.literal("move"), id: z.string().uuid(), date: Ymd.nullable(), time: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(), /** the calendar's day view: the time of day is the person's own choice */ timeSet: z.boolean().optional() }),
  z.object({ action: z.literal("used"), id: z.string().uuid(), used: z.boolean().optional() }),
  z.object({ action: z.literal("drop"), id: z.string().uuid() }),
  z.object({ action: z.literal("restore"), id: z.string().uuid() }),
  z.object({ action: z.literal("delete"), id: z.string().uuid() }),
  z.object({ action: z.literal("draft"), id: z.string().uuid(), /** the language of the post; without it the idea's own */ language: z.enum(["lv", "ru", "en"]).optional() }),
  z.object({ action: z.literal("lab"), id: z.string().uuid() }),
  z.object({ action: z.literal("replace"), id: z.string().uuid(), request: z.string().max(300).optional() }),
  z.object({ action: z.literal("build"), businesses: z.array(Biz).min(1), weeks: z.number().int().min(1).max(MAX_WEEKS).optional(), from: Ymd.optional(), trial: z.boolean().optional(), goal: z.string().max(400).optional(),
    /** SA «Аудитория» (≤ 2400) and «Идей» (3..16, the first free slots) */ audienceNotes: z.string().max(2400).optional(), ideaCount: z.number().int().min(3).max(16).optional(),
    /** ONE output language of the whole plan; without it the brand default (lv) */ language: z.enum(["lv", "ru", "en"]).optional(),
    /** Unified plan (idea engine): analysis, scores, Facebook / Threads drafts. Default on; `false` = the plan as before. */
    ie: z.boolean().optional(), networks: z.array(z.enum(["instagram", "facebook", "threads"])).max(3).optional() }),
  /** A6: analysis + three scores + Facebook / Threads drafts for ideas already in the plan (one idea or the visible week), in the worker. */
  z.object({ action: z.literal("analyse"), id: z.string().uuid().optional(), ids: z.array(z.string().uuid()).max(ANALYSE_MAX).optional() }),
  /** SA CAL D4: a Threads draft from the idea, no AI (the analyst's Threads text or the idea's own words); one per idea. */
  z.object({ action: z.literal("threads"), id: z.string().uuid(), language: z.enum(["lv", "ru", "en"]).optional() }),
  z.object({ action: z.literal("rerequest"), runId: z.string().uuid() }),
  /** Round 8: «Взять в план» — one or several proposals of open plans become planned ideas (the plan card closes when nothing is left). */
  z.object({ action: z.literal("acceptIdeas"), ids: z.array(z.string().uuid()).min(1).max(60) }),
  /** Round 8: «Отклонить все…» — the plan card is rejected and its proposals dropped at once (restorable: `restoreRun`). */
  z.object({ action: z.literal("rejectRun"), runId: z.string().uuid() }),
  /** «Вернуть план»: a rejected plan run comes back (the ideas its rejection dropped, the run `done`, a new card in «Решения»). */
  z.object({ action: z.literal("restoreRun"), runId: z.string().uuid() }),
  z.object({ action: z.literal("readiness"), business: Biz }),
  z.object({ action: z.literal("rubrics"), business: Biz }),
  z.object({ action: z.literal("saveRubrics"), business: Biz, rubrics: z.array(z.object({ key: z.string().max(40), label: z.string().max(60), share: z.number().min(0).max(100), pillar: z.string(), risk: z.enum(["low", "high"]).optional(), formats: z.array(z.string()).optional(), topics: z.array(z.string().max(160)).max(12).optional() })).max(12) }),
]);

export const POST = route(async (req: Request) => {
  const s = await dSession("content.plan", true);
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "create": { const { action: _a, timeSet, ...rest } = b; return json({ idea: ideaView(await createIdea(s, { ...rest, ...(timeSet ? { details: { timeSet: true } } : {}) } as never)) }); }
    case "update": { const { action: _a, id, ...patch } = b; return json({ idea: ideaView(await updateIdea(s, id, patch as never)) }); }
    case "move": return json({ idea: ideaView(await moveIdea(s, b.id, b.date, b.time, b.timeSet)) });
    case "used": return json({ idea: ideaView(await setIdeaUsed(s, b.id, b.used !== false)) });
    case "drop": {
      // round 8: «Убрать» of a proposal of an open plan is a plan decision (rights of the plan card; the card closes when nothing is left)
      const cur = await getIdea(s, b.id);
      if (cur.status === "new" && cur.planRunId && (await openRunIdsOf([cur.planRunId])).size) {
        const r = await dropProposal(s, b.id);
        return json({ idea: ideaView(r.idea), closed: r.closed, runId: r.runId });
      }
      return json({ idea: ideaView(await dropIdea(s, b.id)) });
    }
    case "restore": return json({ idea: ideaView(await restoreIdea(s, b.id)) });
    case "delete": await deleteIdea(s, b.id); return json({ ok: true });
    // `postId` at the top level: the plan screen opens the post (written at once when the AI is ready).
    case "draft": { const r = await ideaToDraft(s, b.id, { language: b.language }); return json({ ...r, postId: r.post.id }); }
    case "lab": return json(await ideaToLab(s, b.id));
    case "replace": {
      const r = await replaceIdea(s, b.id, b.request ?? "");
      // A6: the new idea gets its analysis and scores at once (the old ones described the previous idea)
      const a = await requestIdeaAnalysis(s, [r.idea.id]).catch(() => null);
      const idea = a?.queued.length ? await getIdea(s, r.idea.id) : r.idea;
      return json({ ...r, idea: ideaView(idea) });
    }
    case "build": { const run = await startAndRunPlan(s, { ...b, ie: b.ie ?? true }); const v = await runView(s, run.id); return json({ run: { ...v, ideas: v.ideas.map(ideaView) } }); }
    case "analyse": {
      const ids = [...(b.id ? [b.id] : []), ...(b.ids ?? [])];
      if (!ids.length) throw new UserError("Нет идей для разбора.");
      return json(await requestIdeaAnalysis(s, ids));
    }
    case "threads": return json(await threadsFromIdea(s, b.id, new Date(), { language: b.language }));
    case "rerequest": await reRequestPlan(s, b.runId); return json({ ok: true });
    case "acceptIdeas": return json(await acceptProposals(s, b.ids));
    case "rejectRun": return json(await rejectRun(s, b.runId));
    case "restoreRun": return json({ ok: true, ...(await restoreRejectedPlan(s, b.runId)) });
    case "readiness": assertScope(s, b.business); return json({ readiness: await planReadinessOf(b.business) });
    case "rubrics": assertScope(s, b.business); return json({ rubrics: await loadRubrics(b.business) });
    case "saveRubrics": {
      assertContent(s, "content.write", b.business);
      const rubrics = normalizeRubrics(b.rubrics as never, b.business as Business);
      await setSetting("content.pillars", rubrics as never, b.business);
      return json({ rubrics });
    }
  }
});
