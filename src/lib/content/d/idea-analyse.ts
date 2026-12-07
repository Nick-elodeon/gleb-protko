/**
 * A6 (sa-gap): «Разобрать идею» and «Оценить неделю» for ideas that are already in the plan (made before the idea engine, added by
 * hand, replaced or edited). The same analyst + judge + code scores as the unified plan (`analyseItems` in idea-engine.ts), written
 * as `details.ie`, `idea_analysis` and the idea's Threads row. Nothing else of the idea changes: day, time, format, post and status
 * stay as they are.
 *
 * The work runs in the worker (`Q.ideaAnalyse`, one job per request). While it runs the idea carries `details.ieQueued`
 * ({ at, batch }); the plan screen polls and shows the progress. A model failure leaves `details.ieError` and the idea as it was.
 * One business per analyst call: the brands are never mixed (cards, own posts and the brand block are of the idea's business).
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { UserError } from "@/lib/crm/errors";
import { userActor, withTx, type Actor } from "@/lib/mutate";
import { getBrand } from "@/lib/posts";
import { ymd } from "@/lib/time";
import { assertContent, inScope } from "./access";
import { ideaDate } from "./ideas";
import { DEFAULT_IE_NETWORKS, analyseItems, ieOfStored, ownInstagramStats, trendCardsForScoring, writeIdeaEngineRows, type AnalyseItem } from "./idea-engine";
import { finalizePlanScores } from "../ie/scores";
import { queuedMark, type QueuedMark } from "./idea-queued";
export { queuedMark, IE_QUEUED_TTL_MS } from "./idea-queued";
import { parseIdeaEngineMeta } from "../ie/schema";
import type { PanelFormat } from "../ie/taxonomy";

type Idea = typeof schema.contentIdeas.$inferSelect;

/** At most this many ideas per request («Оценить неделю» of a full week of two brands is ~20). */
export const ANALYSE_MAX = 40;
/** Which of the ideas can be analysed: a plan idea (not a Threads row) with a business, not dropped, not already being analysed. */
export function analysable(i: Pick<Idea, "source" | "business" | "status" | "details">, now = Date.now()): boolean {
  return i.source !== "threads" && !!i.business && i.status !== "dropped" && !queuedMark(i.details, now);
}

/**
 * Marks the ideas and queues one job. Returns the ids that were queued (the others were skipped: Threads rows, no business, dropped,
 * already in work). Write permission is checked per business.
 */
export async function requestIdeaAnalysis(s: Session, ids: string[]): Promise<{ batch: string; queued: string[]; skipped: number }> {
  const uniq = [...new Set(ids)].slice(0, ANALYSE_MAX);
  if (!uniq.length) throw new UserError("Нет идей для разбора.");
  const rows = (await db().select().from(schema.contentIdeas).where(inArray(schema.contentIdeas.id, uniq))).filter((r) => inScope(s, r.business));
  for (const b of new Set(rows.map((r) => r.business).filter((x): x is Business => !!x))) assertContent(s, "content.write", b);
  const ok = rows.filter((r) => analysable(r));
  const batch = randomUUID();
  if (!ok.length) return { batch, queued: [], skipped: uniq.length };
  const mark: QueuedMark = { at: new Date().toISOString(), batch };
  await db().update(schema.contentIdeas).set({ details: sql`(${schema.contentIdeas.details} - 'ieError') || ${JSON.stringify({ ieQueued: mark })}::jsonb` })
    .where(inArray(schema.contentIdeas.id, ok.map((r) => r.id)));
  const queued = ok.map((r) => r.id);
  try {
    const { enqueue, Q } = await import("@/lib/queue");
    await enqueue(Q.ideaAnalyse, { ids: queued, actorId: s.userId, batch }, { singletonKey: `idea-analyse:${batch}` });
  } catch (e) {
    // no queue (dev without the worker): run in the background of this process
    console.warn("[idea-analyse] queue unavailable, running inline", (e as Error).message);
    void analyseStoredIdeas(queued, userActor(s.userId), batch).catch((err) => console.error("[idea-analyse]", err));
  }
  return { batch, queued, skipped: uniq.length - queued.length };
}

const det = (i: Idea) => (i.details ?? {}) as Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** The analyst's input for a stored idea (its own caption draft / scenario if the plan wrote one). */
export function storedItem(n: number, i: Idea, fallbackLanguage: "ru" | "lv" | "en"): AnalyseItem {
  const d = det(i);
  const lang = d.language === "lv" || d.language === "ru" || d.language === "en" ? d.language : fallbackLanguage;
  return {
    n, title: i.title.slice(0, 200), hook: (i.hook || i.title).slice(0, 300), format: (["story", "post", "carousel", "reel"].includes(i.format) ? i.format : "post") as AnalyseItem["format"],
    rubric: (str(d.rubric) || i.pillar).slice(0, 60), language: lang, caption: str(d.caption_draft).slice(0, 900), cta: (i.cta || "").slice(0, 200), date: ideaDate(i) ?? ymd(new Date()),
  };
}

/**
 * The worker's job. Ideas of one business are analysed together (scores finished on the batch, like a plan); each idea is written in
 * its own transaction. Returns the counts; never throws for a model problem.
 */
export async function analyseStoredIdeas(ids: string[], actor: Actor, batch: string = randomUUID()): Promise<{ done: number; failed: number }> {
  const C = schema.contentIdeas;
  const rows = ids.length ? await db().select().from(C).where(inArray(C.id, ids)) : [];
  let done = 0, failed = 0;
  const byBiz = new Map<Business, Idea[]>();
  for (const r of rows) if (r.business && r.source !== "threads" && r.status !== "dropped") byBiz.set(r.business, [...(byBiz.get(r.business) ?? []), r]);
  const fail = async (list: Idea[], text: string) => {
    if (!list.length) return;
    await db().update(C).set({ details: sql`(${C.details} - 'ieQueued') || ${JSON.stringify({ ieError: text.slice(0, 200) })}::jsonb` }).where(inArray(C.id, list.map((r) => r.id)));
    failed += list.length;
  };
  // rows that are not analysable any more (dropped, a Threads row): just clear the mark
  const skipped = rows.filter((r) => !(r.business && r.source !== "threads" && r.status !== "dropped"));
  if (skipped.length) await db().update(C).set({ details: sql`${C.details} - 'ieQueued'` }).where(inArray(C.id, skipped.map((r) => r.id)));

  for (const [business, list] of byBiz) {
    try {
      const brand = await getBrand(business).catch(() => null);
      const first = brand?.defaultLanguages?.[0];
      const lang: "ru" | "lv" | "en" = first === "ru" || first === "en" ? first : "lv";
      const cards = await trendCardsForScoring(business);
      const own = await ownInstagramStats(business).catch(() => null);
      const items = list.map((r, k) => storedItem(k + 1, r, lang));
      const res = await analyseItems({ ref: { type: "content_idea", id: list[0].id }, key: `idea:${batch}:${business}`, inputId: batch, business, networks: DEFAULT_IE_NETWORKS, actor, cards, own }, items);
      const ok = list.map((r, k) => ({ r, p: res.scored.get(k + 1) })).filter((x): x is { r: Idea; p: NonNullable<typeof x.p> } => !!x.p);
      await fail(list.filter((r) => !ok.some((x) => x.r.id === r.id)), res.analystNote ? `Разбор не получился: ${res.analystNote}` : "Разбор не получился: нет ответа ИИ.");
      const finals = finalizePlanScores(ok.map((x) => x.p.raw));
      for (let k = 0; k < ok.length; k++) {
        const { r, p } = ok[k];
        const d = det(r);
        const prev = parseIdeaEngineMeta(d);
        const built = ieOfStored(p, finals[k], {
          family: r.planRunId ?? prev?.family ?? `analyse:${batch}`, format: r.format as PanelFormat, caption: str(d.caption_draft), formatPlan: d.format_plan as never,
          networks: DEFAULT_IE_NETWORKS, business, noTrends: cards.length === 0, planLeader: prev?.planLeader,
          lineage: prev?.lineage && prev.leaderId ? { lineage: prev.lineage, leaderId: prev.leaderId } : undefined,
        });
        if (!built) { await fail([r], "Разбор не прошёл проверку формата."); continue; }
        await writeStored(r, built);
        done++;
      }
    } catch (e) {
      console.error("[idea-analyse]", business, e);
      await fail(list, "Разбор прервался. Попробуйте ещё раз.");
    }
  }
  return { done, failed };
}

/** One idea: details.ie (marks cleared), its idea_analysis row, its Threads row (an untouched draft is replaced, a worked one stays). */
async function writeStored(r: Idea, ie: NonNullable<ReturnType<typeof ieOfStored>>) {
  const C = schema.contentIdeas;
  await withTx(async (tx) => {
    const [cur] = await tx.select().from(C).where(eq(C.id, r.id)).for("update");
    if (!cur) return;
    const { ieQueued: _q, ieError: _e, ieStale: _s, ...rest } = det(cur);
    const details = { ...rest, ie };
    await tx.update(C).set({ details, updatedAt: new Date() }).where(eq(C.id, r.id));
    await tx.delete(schema.ideaAnalysis).where(eq(schema.ideaAnalysis.ideaId, r.id));
    // the idea's earlier Threads rows: an untouched draft is replaced; an approved, edited or queued one stays (and no second is made)
    const kids = await tx.select({ id: C.id, status: C.status, details: C.details }).from(C)
      .where(and(eq(C.source, "threads"), ne(C.status, "dropped"), sql`${C.details}->'threads'->>'ideaId' = ${r.id}`));
    const untouched = (k: (typeof kids)[number]) => {
      const t = ((k.details ?? {}) as { threads?: { status?: string; edited?: boolean; publish?: unknown } }).threads ?? {};
      return k.status === "new" && t.status !== "approved" && !t.edited && !t.publish;
    };
    const drop = kids.filter(untouched).map((k) => k.id);
    if (drop.length) await tx.delete(C).where(inArray(C.id, drop));
    // lineage columns and the leader were settled when the plan wrote the idea: not again (no `parentIdeaId` here)
    const { parentIdeaId: _p, ...forRows } = details as Record<string, unknown>;
    await writeIdeaEngineRows(tx, { runId: cur.planRunId, business: cur.business!, ideaId: cur.id, pillar: cur.pillar, date: ideaDate(cur), details: forRows, noThreads: kids.length > drop.length });
  });
}
