import { and, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { getBrand, nextSlot } from "@/lib/posts";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { can } from "@/lib/auth/can";
import type { Session } from "@/lib/auth";
import type { Business } from "@/lib/db/schema";
import { upcomingOccasions, rigaToday } from "@/lib/content-core/seasonal";
import { reelNeedsMontage } from "@/lib/content/reel-state";
import { parseIdeaEngineMeta } from "@/lib/content/ie/schema";
import { buildCalendarEntries, type DeliverySource, type IdeaSource, type PostSource } from "@/lib/content/cal/entries";
import { addDays } from "@/lib/content/cal/range";
import { freeSlotsOf } from "@/lib/content/cal/free-slots";
import { dayKeyInZone } from "@/lib/content/cal/zone";
import { currentLocale } from "@/i18n";
import { genreForHook } from "@/lib/montage/genre-guide";
import type { CalendarResponse, CalendarSlot } from "@/lib/content/cal/types";
import { livePost } from "@/lib/content/live-posts";
import { awaitingApprovalCond, countAwaitingApproval, openCardPostIds } from "@/lib/content/awaiting-approval";
import { listIdeas } from "./ideas";
import { isPlanIdea } from "@/lib/content/plan-ideas";
import { openRunIdsOf } from "./plan-proposals";

const POST_STATUSES = ["draft", "generating", "ready", "pending_approval", "scheduled", "approved", "publishing", "published", "failed", "rejected"] as const;
const IDEA_TAKE = 1000, POST_TAKE = 1500;

/**
 * One light read of everything the calendar shows in [from, to): posts of the businesses (by their day), plan ideas without a post,
 * the Threads texts of the plan, the free posting slots and the holidays. It writes nothing. A person sees only the businesses of `businesses`.
 */
/**
 * Round 6: the picture of a post in the calendar — the first public image among its cover, rendered slides and source photos
 * (`/api/files/<key>`, the library's rule), else a public video (`video:/api/files/<key>`: the card shows its first frame).
 */
export async function postCovers(rows: readonly { id: string; coverAssetId: string | null; outputAssetIds: string[] | null; sourceAssetIds: string[] | null }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const candidates = (p: (typeof rows)[number]) => [p.coverAssetId, ...(p.outputAssetIds ?? []), ...(p.sourceAssetIds ?? [])].filter((x): x is string => !!x).slice(0, 12);
  const ids = [...new Set(rows.flatMap(candidates))];
  if (!ids.length) return out;
  const A = schema.assets;
  const assets = await db().select({ id: A.id, key: A.storageKey, kind: A.kind, vis: A.visibility }).from(A).where(inArray(A.id, ids));
  const byId = new Map(assets.filter((a) => a.vis === "public" && /^[\w./-]+$/u.test(a.key)).map((a) => [a.id, a]));
  for (const p of rows) {
    const list = candidates(p).map((id) => byId.get(id)).filter((a): a is NonNullable<typeof a> => !!a);
    const img = list.find((a) => a.kind === "image");
    const vid = list.find((a) => a.kind === "video");
    if (img) out.set(p.id, `/api/files/${img.key}`);
    else if (vid) out.set(p.id, `video:/api/files/${vid.key}`);
  }
  return out;
}

type PostRow = typeof schema.posts.$inferSelect;
/**
 * Round 7: the posts of these businesses that wait for approval (awaiting-approval.ts) and have no time: each gets the moment it would
 * go — its idea's planned time when it is still ahead, else the brand's nearest free time after the previous one (nextSlot). Nothing is written.
 */
export async function placeUndatedAwaiting(biz: readonly Business[], now = new Date()): Promise<PostRow[]> {
  const P = schema.posts, I = schema.contentIdeas;
  const rows = await db().select().from(P).where(and(inArray(P.business, [...biz]), awaitingApprovalCond(), isNull(P.scheduledAt), isNull(P.publishedAt))).orderBy(P.createdAt).limit(100);
  if (!rows.length) return [];
  const ideaIds = [...new Set(rows.map((r) => r.ideaId).filter((x): x is string => !!x))];
  const ideas = ideaIds.length ? await db().select({ id: I.id, plannedAt: I.plannedAt }).from(I).where(inArray(I.id, ideaIds)) : [];
  const ideaAt = new Map(ideas.filter((i) => i.plannedAt && i.plannedAt > now).map((i) => [i.id, i.plannedAt!] as const));
  const after = new Map<string, Date>();
  const out: PostRow[] = [];
  for (const r of rows) {
    let at: Date | null = r.ideaId ? ideaAt.get(r.ideaId) ?? null : null;
    if (!at) {
      const from = after.get(`${r.business}|${r.format}`) ?? now;
      at = await nextSlot(r.format, from, r.business).catch(() => null);
      if (at) after.set(`${r.business}|${r.format}`, new Date(at.getTime() + 60_000));
    }
    if (at) out.push({ ...r, scheduledAt: at });
  }
  return out;
}

export async function readCalendar(s: Session, businesses: readonly Business[], range: { from: Date; to: Date }, now = new Date()): Promise<CalendarResponse> {
  const biz = businesses.filter((b) => s.businesses.includes(b));
  const base: CalendarResponse = { serverNow: now.toISOString(), range: { from: range.from.toISOString(), to: range.to.toISOString() }, entries: [], brands: [], undatedCount: 0, slots: [], occasions: [] };
  if (!biz.length) return base;
  const writable = new Map(biz.map((b) => [b, can(s, "content.write", { business: b })]));
  const brands = new Map(biz.map((b) => [b as string, { slug: b as string, writable: writable.get(b) === true }]));
  base.brands = [...brands.values()];
  const planOn = (await loadFeatureFlags())["content.plan"] === true;
  const P = schema.posts, I = schema.contentIdeas;

  const postRows = await db().select().from(P).where(and(inArray(P.business, biz), livePost(), inArray(P.status, [...POST_STATUSES]),
    or(and(gte(P.scheduledAt, range.from), lt(P.scheduledAt, range.to)), and(gte(P.publishedAt, range.from), lt(P.publishedAt, range.to))))).limit(POST_TAKE);
  // round 3: the SAME read as «Идеи недели» (GET /api/content/plan → listIdeas: same businesses, same «Лента Threads» rule), not a second query
  const ideaRows = planOn ? (await listIdeas(s, { businesses: [...biz], from: range.from, to: range.to, limit: IDEA_TAKE })).filter(isPlanIdea) : [];
  // round 7: «Ждут одобрения 0 (всего 3)» and no card — a post that waits for approval and has no time yet stands on the day it WOULD
  // go: its idea's planned moment, else the brand's nearest free time (one after another, never two on one slot). The card says «план …».
  const placed = await placeUndatedAwaiting(biz, now);
  for (const row of placed) if (row.scheduledAt && row.scheduledAt >= range.from && row.scheduledAt < range.to && !postRows.some((p) => p.id === row.id)) postRows.push(row);
  const planTimeIds = new Set(placed.map((p) => p.id));
  const ids = postRows.map((p) => p.id);
  const deliveryRows = ids.length ? await db().select().from(schema.publicationDeliveries).where(inArray(schema.publicationDeliveries.postId, ids)) : [];
  const undated = planOn ? await db().select({ n: sql<number>`count(*)::int` }).from(I).where(and(inArray(I.business, biz), inArray(I.status, ["new"]), sql`${I.plannedAt} is null`, sql`${I.source} <> 'threads'`)) : [{ n: 0 }];

  // stage 2: the series of the posts on screen (↻ and «Серия: пн, ср 08:00») and the sticker stories that wait to be put out by hand
  const seriesIds = [...new Set(postRows.map((p) => p.seriesId).filter((x): x is string => !!x))];
  const seriesRows = seriesIds.length ? await db().select().from(schema.postSeries).where(inArray(schema.postSeries.id, seriesIds)) : [];
  const seriesById = new Map(seriesRows.map((r) => [r.id, r]));
  const waiting = await (await import("@/lib/content/series/sticker")).waitingManual(postRows.filter((p) => p.storySticker).map((p) => p.id));
  const cards = await openCardPostIds(postRows.filter((p) => p.status === "ready").map((p) => p.id));
  const covers = await postCovers(postRows);
  const posts: PostSource[] = postRows.map((p) => ({
    id: p.id, business: p.business, format: p.format as PostSource["format"], status: p.status, scheduledAt: p.scheduledAt, publishedAt: p.publishedAt, caption: p.caption, brief: p.brief,
    cover: covers.get(p.id) ?? null, error: p.error, ideaId: p.ideaId, ...(p.status === "ready" ? { awaiting: cards.has(p.id) } : {}),
    flag: reelNeedsMontage(p) ? "needs_montage" : p.format === "carousel" && p.status === "ready" && (p.quality as { pass?: boolean } | null)?.pass === false ? "needs_fix" : undefined,
    canApprove: can(s, "approval.decide", { type: "post", business: p.business, authorId: s.role === "owner" ? null : p.createdBy }),
    ...(p.seriesId && seriesById.get(p.seriesId) && !seriesById.get(p.seriesId)!.deletedAt ? { series: (() => { const r = seriesById.get(p.seriesId!)!; return { id: r.id, mode: r.mode, freq: r.freq, interval: r.interval, byWeekday: r.byWeekday, time: r.time, date: p.seriesDate ?? "" }; })() } : {}),
    ...(waiting.has(p.id) ? { manualWait: true } : {}),
    ...(planTimeIds.has(p.id) ? { planTime: true } : {}),
  }));
  const ideas: IdeaSource[] = ideaRows.flatMap((i) => i.plannedAt ? [{
    id: i.id, business: i.business, source: i.source, format: i.format, status: i.status, plannedAt: i.plannedAt, title: i.title, hook: i.hook, postId: i.postId, details: i.details, planRunId: i.planRunId,
    ie: parseIdeaEngineMeta(i.details), ...(i.format === "reel" ? { genre: genreForHook(parseIdeaEngineMeta(i.details)?.analysis.hook.type) } : {}),
  }] : []);
  const deliveries: DeliverySource[] = deliveryRows.map((d) => ({ id: d.id, postId: d.postId, channel: d.channel, format: d.format, status: d.status, scheduledAt: d.scheduledAt, permalink: d.permalink, error: d.error }));
  // round 8: proposals of open plans wait in «Предложения ИИ» under the calendar, not in the grid
  const openRuns = await openRunIdsOf(ideas.map((i) => i.planRunId));
  const { entries, truncated } = buildCalendarEntries({ posts, ideas, deliveries }, { from: range.from, to: range.to, brands, openRuns });

  // free posting slots of the brands, computed AFTER every idea and post is placed (round 3): a slot of a brand is not free when any
  // entry of that brand stands at that time (free-slots.ts — the page applies the same rule after a move)
  const tz = env().TZ_BUSINESS;
  const dayOf = (iso: string) => dayKeyInZone(new Date(iso), tz);
  const all: CalendarSlot[] = [];
  const brandRows = await Promise.all(biz.map((b) => getBrand(b)));
  const firstDay = dayOf(range.from.toISOString());
  const count = Math.min(70, Math.round((range.to.getTime() - range.from.getTime()) / 86_400_000) + 1);
  for (let i = 0; i < count; i += 1) {
    const day = addDays(firstDay, i);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    brandRows.forEach((brand, index) => {
      for (const slot of brand.postingSlots) if (slot.weekday === weekday) all.push({ date: day, time: slot.time, format: slot.format as CalendarSlot["format"], business: biz[index] });
    });
  }
  const slots = freeSlotsOf(all, entries, tz);
  const occasions = planOn ? upcomingOccasions(rigaToday(), 120, 40).map((o) => ({ id: o.id, date: dayKeyInZone(o.date, tz), name: o.name[currentLocale()] })).filter((o) => o.date >= firstDay && o.date <= addDays(firstDay, count)) : [];
  const awaitingApproval = Object.fromEntries(await Promise.all(biz.map(async (b) => [b, await countAwaitingApproval([b])] as const)));
  return { ...base, entries, awaitingApproval, undatedCount: undated[0]?.n ?? 0, slots, occasions, ...(truncated ? { truncated: true as const } : {}) };
}
