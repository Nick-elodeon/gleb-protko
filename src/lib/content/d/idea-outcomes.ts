/**
 * Idea engine IE3 — the learning loop of a business (ported from Social Assist src/server/idea-outcomes.ts, docs §E).
 * Job `idea-outcomes` (worker, hourly): every published Instagram / Facebook post of a business (as the insights sync stored it in
 * `media_insights`, read-only — no Meta call here) is measured once per window (Instagram feed 72 h / 7 d, Reels 48 h / 7 d,
 * stories 24 h, Facebook 72 h / 7 d) into `idea_outcomes`; posts from no idea still count for the brand's norm. Then the weekly
 * decision «as of Monday 06:00 Europe/Riga»: leaders (≥ 8 comparable posts, shrunk lift ≥ 1.5, top 20 %, linked to an idea,
 * ≤ 2 per business × network and week) into `idea_leaders`; the next plan develops them. Idempotent: unique (remote id, window)
 * and (outcome) — a second run in the same hour changes nothing. Threads has no counters yet (no insights permission): not measured.
 */
import { and, desc, eq, gte, inArray, isNotNull, lt, lte } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { assertScope } from "./access";
import { parseIdeaEngineMeta } from "../ie/schema";
import {
  decisionPoint, dueWindows, leaderReasons, liftTable, nextWindowInHours, outcomeMetrics, selectLeaders, windowHours, LOOKBACK_DAYS, MIN_GROUP_POSTS,
  type MeasureNetwork, type OutcomeRow, type WindowKind,
} from "../ie/outcomes";
import { measureFormatOf } from "../ie/taxonomy";

export const IDEA_OUTCOMES_CRON = "25 * * * *";
const HOUR = 3_600_000;
/** Candidates nobody developed in 4 weeks are no longer offered to the plan. */
const LEADER_TTL_DAYS = 28;

const mediaFormat = (mediaType: string | null) => (/REEL/i.test(mediaType ?? "") ? "reel" : /STORY/i.test(mediaType ?? "") ? "story" : "feed");
const networkOf = (channel: string): MeasureNetwork | null => (channel === "instagram" ? "instagram" : channel === "facebook" ? "facebook" : null);

/** media_insights rows of the last 90 days with the idea they came from (posts.idea_id, or content_ideas.post_id). */
async function measurable(now: Date, business?: Business) {
  const I = schema.mediaInsights, P = schema.posts, C = schema.contentIdeas;
  const since = new Date(now.getTime() - (LOOKBACK_DAYS + 1) * 86_400_000);
  const rows = await db().select().from(I).where(and(isNotNull(I.business), isNotNull(I.postedAt), gte(I.postedAt, since), inArray(I.channel, ["instagram", "facebook"]), business ? eq(I.business, business) : undefined));
  const postIds = [...new Set(rows.map((r) => r.postId).filter((x): x is string => !!x))];
  const posts = postIds.length ? await db().select({ id: P.id, ideaId: P.ideaId, format: P.format }).from(P).where(inArray(P.id, postIds)) : [];
  const ideas = postIds.length ? await db().select({ id: C.id, postId: C.postId }).from(C).where(inArray(C.postId, postIds)) : [];
  const postOf = new Map(posts.map((p) => [p.id, p]));
  const ideaOfPost = new Map(ideas.map((i) => [i.postId!, i.id]));
  return rows.map((r) => {
    const network = networkOf(r.channel)!;
    const post = r.postId ? postOf.get(r.postId) : undefined;
    const format = measureFormatOf(network, post?.format ?? mediaFormat(r.mediaType));
    return { row: r, network, format, ideaId: (post?.ideaId ?? (r.postId ? ideaOfPost.get(r.postId) : undefined)) ?? null, business: r.business as Business };
  });
}

async function followersOf(business: Business, at: Date): Promise<number | null> {
  const A = schema.accountDaily;
  const [r] = await db().select({ f: A.followers }).from(A).where(and(eq(A.business, business), lte(A.day, at.toISOString().slice(0, 10)), isNotNull(A.followers))).orderBy(desc(A.day)).limit(1);
  return r?.f ?? null;
}

export type OutcomesResult = { measured: number; waiting: number; leaders: number; expired: number; weekStart: string };

export async function runIdeaOutcomes(now = new Date()): Promise<OutcomesResult> {
  const items = await measurable(now);
  const O = schema.ideaOutcomes;
  const ids = items.map((x) => x.row.igMediaId);
  const existing = ids.length ? await db().select({ remoteId: O.remoteId, windowKind: O.windowKind }).from(O).where(inArray(O.remoteId, ids)) : [];
  const done = new Map<string, Set<WindowKind>>();
  for (const e of existing) (done.get(e.remoteId) ?? done.set(e.remoteId, new Set()).get(e.remoteId)!).add(e.windowKind as WindowKind);
  const followers = new Map<string, number | null>();
  let measured = 0, waiting = 0;
  for (const it of items) {
    const r = it.row;
    const due = dueWindows({ network: it.network, format: it.format, publishedAt: r.postedAt!, now, measured: done.get(r.igMediaId) ?? new Set() });
    for (const w of due) {
      // The numbers must be read after the window closed: until the sync refreshes them, wait (the next hourly run tries again).
      const spec = windowHours(it.network, it.format);
      const closesAt = r.postedAt!.getTime() + (w.kind === "early" ? spec.early : spec.final ?? spec.early) * HOUR;
      if (r.fetchedAt.getTime() < closesAt) { waiting++; continue; }
      const story = it.format === "story";
      const m = outcomeMetrics(story ? {} : { likes: r.likes, comments: r.comments }, it.network, w.late);
      const extra: Record<string, number> = {};
      for (const [k, v] of [["reach", r.reach], ["saves", r.saves], ["shares", r.shares], ["views", r.views]] as const) if (v > 0) extra[k] = v;
      if (!followers.has(it.business)) followers.set(it.business, it.network === "instagram" ? await followersOf(it.business, now) : null);
      const rows = await db().insert(O).values({
        business: it.business, ideaId: it.ideaId, postId: r.postId, network: it.network, format: it.format, remoteId: r.igMediaId, windowKind: w.kind,
        metrics: { ...m, ...extra }, engagement: m.engagement, exposure: it.network === "instagram" ? followers.get(it.business) ?? null : null, boosted: false, publishedAt: r.postedAt!, measuredAt: now,
      }).onConflictDoNothing().returning({ id: O.id });
      measured += rows.length;
    }
  }
  // SA MG5 (MONTAGE_LINK, on as on SA prod): propose the published Reels of exported montages; a failing pass never stops the measurements
  try { const { proposeMontageLinks } = await import("@/lib/video-editor/montage-run"); await proposeMontageLinks(now); } catch (e) { console.error("[idea-outcomes] montage links failed", (e as Error)?.name); }
  const { leaders, weekStart } = await decideLeaders(now);
  const L = schema.ideaLeaders;
  const expired = await db().update(L).set({ status: "expired" }).where(and(eq(L.status, "candidate"), lt(L.createdAt, new Date(now.getTime() - LEADER_TTL_DAYS * 86_400_000)))).returning({ id: L.id });
  return { measured, waiting, leaders, expired: expired.length, weekStart };
}

const rowOf = (o: typeof schema.ideaOutcomes.$inferSelect): OutcomeRow => ({
  outcomeId: o.id, brandId: o.business, ideaId: o.ideaId, network: o.network, format: o.format, windowKind: o.windowKind,
  engagement: o.engagement, exposure: o.exposure, boosted: o.boosted, measuredAt: o.measuredAt, publishedAt: o.publishedAt,
});

/** The weekly decision as of Monday 06:00 Riga. Re-running it in the same week only adds what the quota still allows (normally nothing). */
export async function decideLeaders(now = new Date()): Promise<{ leaders: number; weekStart: string }> {
  const { asOf, weekStart } = decisionPoint(now, "Europe/Riga");
  const O = schema.ideaOutcomes, L = schema.ideaLeaders;
  const from = new Date(asOf.getTime() - LOOKBACK_DAYS * 86_400_000);
  const rows = (await db().select().from(O).where(and(gte(O.publishedAt, from), lte(O.measuredAt, asOf)))).map(rowOf);
  const prior = await db().select({ outcomeId: L.outcomeId, business: L.business, network: L.network, weekStart: L.weekStart }).from(L);
  const already = new Map<string, number>();
  for (const p of prior) if (p.weekStart === weekStart) already.set(`${p.business}\u0000${p.network}`, (already.get(`${p.business}\u0000${p.network}`) ?? 0) + 1);
  const all = await db().select({ id: O.id, metrics: O.metrics }).from(O).where(inArray(O.id, rows.length ? rows.map((r) => r.outcomeId) : ["00000000-0000-0000-0000-000000000000"]));
  const complete = new Set(all.filter((x) => typeof (x.metrics as { reach?: unknown }).reach === "number").map((x) => x.id));
  const { leaders } = selectLeaders(rows, { asOf, alreadyThisWeek: already, exclude: new Set(prior.map((p) => p.outcomeId)) });
  if (!leaders.length) return { leaders: 0, weekStart };
  const ideas = await db().select({ id: schema.contentIdeas.id, details: schema.contentIdeas.details }).from(schema.contentIdeas).where(inArray(schema.contentIdeas.id, leaders.map((l) => l.ideaId)));
  let n = 0;
  for (const l of leaders) {
    const card = parseIdeaEngineMeta(ideas.find((i) => i.id === l.ideaId)?.details)?.analysis;
    const r = await db().insert(L).values({
      business: l.brandId as Business, outcomeId: l.outcomeId, ideaId: l.ideaId, network: l.network, format: l.format, lift: l.lift, liftShrunk: l.liftShrunk, groupSize: l.groupSize,
      reasons: leaderReasons(card, l.format), incomplete: !complete.has(l.outcomeId), status: "candidate", weekStart,
    }).onConflictDoNothing().returning({ id: L.id });
    n += r.length;
  }
  return { leaders: n, weekStart };
}

// ------------------------------------------------------------------ «Табло идей» (read)

export type IdeaBoard = {
  business: Business;
  leaders: { id: string; ideaId: string; title: string; network: string; format: string; lift: number; reasons: { kind: string; value: string }[]; incomplete: boolean; status: string; weekStart: string }[];
  groups: { network: string; format: string; n: number; needed: number; ok: boolean }[];
  recent: { id: string; title: string | null; network: string; format: string; windowKind: string; likes: number | null; comments: number | null; lift: number | null; measuredAt: string; late: boolean }[];
  pending: { posts: number; nextInHours: number | null };
};

export async function ideaBoard(s: Session, business: Business, now = new Date()): Promise<IdeaBoard> {
  assertScope(s, business);
  const O = schema.ideaOutcomes, L = schema.ideaLeaders, C = schema.contentIdeas;
  const leaderRows = await db().select({ l: L, title: C.title }).from(L).leftJoin(C, eq(C.id, L.ideaId)).where(eq(L.business, business)).orderBy(desc(L.createdAt)).limit(6);
  const from = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000);
  const outcomes = await db().select({ o: O, title: C.title }).from(O).leftJoin(C, eq(C.id, O.ideaId)).where(and(eq(O.business, business), gte(O.publishedAt, from))).orderBy(desc(O.measuredAt));
  const finals = outcomes.filter(({ o }) => o.windowKind === "final" || (o.windowKind === "early" && windowHours(o.network as MeasureNetwork, o.format).final === null));
  const groupsMap = new Map<string, typeof finals>();
  for (const x of finals) { const k = `${x.o.network}\u0000${x.o.format}`; (groupsMap.get(k) ?? groupsMap.set(k, []).get(k)!).push(x); }
  const liftOf = new Map<string, number>();
  const groups: IdeaBoard["groups"] = [];
  for (const [k, members] of [...groupsMap.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const [network, format] = k.split("\u0000");
    const t = liftTable(members.map(({ o }) => ({ outcomeId: o.id, engagement: o.engagement, exposure: o.exposure })));
    for (const [id, v] of t.lifts) liftOf.set(id, Math.round(v.lift * 10) / 10);
    groups.push({ network, format, n: t.n, needed: Math.max(0, MIN_GROUP_POSTS - t.n), ok: t.n >= MIN_GROUP_POSTS });
  }
  // posts linked to an idea that still wait for a window
  const items = await measurable(now, business);
  const measuredBy = new Map<string, Set<WindowKind>>();
  for (const { o } of outcomes) (measuredBy.get(o.remoteId) ?? measuredBy.set(o.remoteId, new Set()).get(o.remoteId)!).add(o.windowKind as WindowKind);
  let pendingPosts = 0, nextIn: number | null = null;
  for (const it of items) {
    if (!it.ideaId) continue;
    const h = nextWindowInHours({ network: it.network, format: it.format, publishedAt: it.row.postedAt!, now, measured: measuredBy.get(it.row.igMediaId) ?? new Set() });
    if (h === null) continue;
    pendingPosts++;
    nextIn = nextIn === null ? h : Math.min(nextIn, h);
  }
  return {
    business,
    leaders: leaderRows.map(({ l, title }) => ({ id: l.id, ideaId: l.ideaId, title: title ?? "", network: l.network, format: l.format, lift: Math.round(l.lift * 10) / 10, reasons: l.reasons ?? [], incomplete: l.incomplete, status: l.status, weekStart: l.weekStart })),
    groups,
    recent: outcomes.slice(0, 10).map(({ o, title }) => {
      const m = o.metrics as { likes?: number | null; comments?: number | null; late?: boolean };
      return { id: o.id, title, network: o.network, format: o.format, windowKind: o.windowKind, likes: m.likes ?? null, comments: m.comments ?? null, lift: liftOf.get(o.id) ?? null, measuredAt: o.measuredAt.toISOString(), late: m.late === true };
    }),
    pending: { posts: pendingPosts, nextInHours: nextIn === null ? null : Math.ceil(nextIn) },
  };
}

