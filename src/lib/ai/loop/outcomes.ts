/**
 * `ai-outcomes` (08:20, после проверки рекламных действий в 08:15): итог выполненных предложений через N дней.
 * Итог не пересчитывается заново там, где он уже есть: реклама — `ads_actions.verify_7d|3d`; пост — охват против медианы
 * последних 10 постов бизнеса; заявка — сдвинулась ли стадия сделки. Остальное — `n/a` (нечего мерить, честно).
 * «До/после» — наблюдение, не причина: в интерфейсе подписываем так же (03-spec §7.6).
 */
import { and, desc, eq, isNull, isNotNull, lte, ne } from "drizzle-orm";
import { db, schema } from "../../db";
import type { AiProposal, OutcomeCheck, OutcomeVerdict, ProposalOutcome } from "../../db/schema";

const P = () => schema.aiProposals;

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Пост против медианы охвата: ±15 % — «неясно». Чистая функция. */
export function postVerdict(reach: number | null, base: number | null, n: number): OutcomeVerdict {
  if (reach === null || base === null || n < 3) return "too_little_data";
  if (reach >= base * 1.15) return "better";
  if (reach <= base * 0.85) return "worse";
  return "unclear";
}

async function adsOutcome(p: AiProposal): Promise<OutcomeCheck | null> {
  const id = p.actionRef?.type === "ads_actions" ? p.actionRef.id : null;
  const [a] = id
    ? await db().select().from(schema.adsActions).where(eq(schema.adsActions.id, id))
    : await db().select().from(schema.adsActions).where(eq(schema.adsActions.proposalId, p.id)).limit(1);
  const v = a?.verify7d ?? a?.verify3d;
  if (!v) return null;
  const metric = v.metric;
  return { at: v.at, horizonDays: v.days, source: "ads_actions.verify", metric, before: v.before[metric] ?? null, after: v.after[metric] ?? null, verdict: v.verdict };
}

async function postOutcome(p: AiProposal, now: Date): Promise<OutcomeCheck | null> {
  const postId = p.subjectType === "post" ? p.subjectId : p.actionRef?.type === "posts" ? p.actionRef.id : null;
  if (!postId) return null;
  const [mine] = await db().select({ reach: schema.mediaInsights.reach, at: schema.mediaInsights.postedAt }).from(schema.mediaInsights).where(and(eq(schema.mediaInsights.postId, postId), eq(schema.mediaInsights.channel, "instagram")));
  if (!mine) return null;
  const others = await db().select({ reach: schema.mediaInsights.reach }).from(schema.mediaInsights)
    .innerJoin(schema.posts, eq(schema.posts.id, schema.mediaInsights.postId))
    .where(and(eq(schema.mediaInsights.channel, "instagram"), ne(schema.mediaInsights.postId, postId), p.business ? eq(schema.posts.business, p.business) : undefined, isNotNull(schema.mediaInsights.postedAt), lte(schema.mediaInsights.postedAt, mine.at ?? now)))
    .orderBy(desc(schema.mediaInsights.postedAt)).limit(10);
  const base = median(others.map((o) => o.reach));
  return { at: now.toISOString(), horizonDays: 7, source: "media_insights", metric: "reach", before: base, after: mine.reach, verdict: postVerdict(mine.reach, base, others.length) };
}

async function leadOutcome(p: AiProposal, now: Date): Promise<OutcomeCheck | null> {
  if (p.subjectType !== "deal" || !p.subjectId || !p.executedAt) return null;
  const [d] = await db().select({ stage: schema.deals.stage, at: schema.deals.stageChangedAt, status: schema.deals.status }).from(schema.deals).where(eq(schema.deals.id, p.subjectId));
  if (!d) return null;
  const moved = d.at > p.executedAt;
  const verdict: OutcomeVerdict = d.status === "lost" ? "worse" : moved ? "better" : "unclear";
  return { at: now.toISOString(), horizonDays: 3, source: "deals.stage", metric: "stage_moved", before: 0, after: moved ? 1 : 0, verdict };
}

/** Итог одного предложения или null — данных ещё нет (попробуем завтра, до 14 дней после срока). */
export async function measure(p: AiProposal, now = new Date()): Promise<ProposalOutcome | null> {
  const head = p.fn.split(".")[0];
  let check: OutcomeCheck | null = null;
  if (head === "ads") check = await adsOutcome(p);
  else if (head === "post" || p.fn === "content.slot") check = await postOutcome(p, now);
  else if (head === "lead" || head === "quote") check = await leadOutcome(p, now);
  else return { checks: [], final: "n/a", note: "Для этой функции итог не измеряется" };
  if (!check) {
    const late = p.outcomeDueAt && now.getTime() - p.outcomeDueAt.getTime() > 14 * 86_400_000;
    return late ? { checks: [], final: "too_little_data", note: "Данных для итога так и не появилось" } : null;
  }
  const score = check.verdict === "better" ? 1 : check.verdict === "worse" ? -1 : 0;
  return { checks: [check], final: check.verdict, score };
}

export async function runOutcomes(now = new Date()): Promise<{ measured: number; waiting: number }> {
  const due = await db().select().from(P()).where(and(eq(P().status, "done"), isNull(P().outcome), lte(P().outcomeDueAt, now))).limit(200);
  let measured = 0, waiting = 0;
  for (const p of due) {
    const o = await measure(p, now);
    if (!o) { waiting++; continue; }
    await db().update(P()).set({ outcome: o, updatedAt: now }).where(eq(P().id, p.id));
    measured++;
  }
  const { autoDemote } = await import("./levels");
  await autoDemote(now).catch((e) => console.error("[ai-outcomes] autodemote", (e as Error).message));
  return { measured, waiting };
}
