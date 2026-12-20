/**
 * The answer of «Посты» (GET /api/content/library): the cards, the total, the counts of the status filter and the tags.
 * Round 7: the page renders the first answer on the server (the filter counts were empty for a moment and then appeared), the route
 * answers every next one — both through this function, so the first paint and the later reads are the same numbers.
 */
import type { Session } from "@/lib/auth";
import type { Business } from "@/lib/db/schema";
import { thumbKeys, libraryList, listTags } from "./library";
import { contentCounts } from "@/lib/content/counts";
import { LIBRARY_SORTS, type LibrarySort } from "./library-status";

const csv = (v: string | null) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);

export async function libraryResponse(s: Session, q: URLSearchParams) {
  const biz = q.get("business");
  const businesses: Business[] | undefined = biz === "polar" || biz === "homestory" ? [biz] : undefined;
  const from = q.get("from"), to = q.get("to");
  const r = await libraryList(s, {
    businesses, statuses: csv(q.get("status")), formats: csv(q.get("format")), tagIds: csv(q.get("tag")), favorite: q.get("favorite") === "1" ? true : undefined,
    q: q.get("q") ?? undefined, assetId: q.get("asset") ?? undefined, pillar: q.get("pillar") ?? undefined,
    from: from ? new Date(`${from}T00:00:00Z`) : undefined, to: to ? new Date(`${to}T23:59:59Z`) : undefined,
    archived: q.get("archived") === "1" ? true : undefined,
    sort: (LIBRARY_SORTS as readonly string[]).includes(q.get("sort") ?? "") ? (q.get("sort") as LibrarySort) : "new", offset: Number(q.get("offset") ?? 0) || 0, limit: Math.min(Number(q.get("limit") ?? 48) || 48, 100),
  });
  const thumbs = await thumbKeys([...new Set(r.items.map((i) => i.thumbAssetId).filter((x): x is string => !!x))]);
  const items = r.items.map((i) => ({
    id: i.post.id, business: i.post.business, format: i.post.format, status: i.post.status, shown: i.shown, brief: i.post.brief.slice(0, 4000), caption: (i.post.caption ?? "").slice(0, 200),
    language: i.post.language, preset: i.post.preset, hasOutput: i.hasOutput, deletable: i.deletable, progress: i.progress,
    at: (i.post.scheduledAt ?? i.post.publishedAt ?? i.post.createdAt).toISOString(), updatedAt: i.post.updatedAt.toISOString(), tagIds: i.tagIds, favorite: i.favorite, thumb: i.thumbAssetId ? thumbs[i.thumbAssetId] ?? null : null,
    assetCount: i.assetCount, ideaTitle: i.ideaTitle, insights: i.insights, archived: i.archived,
    // owner 13.12: a Reels card shows a poster frame + duration; «Скачать» = the MP4, «Открыть в монтаже» = its project
    video: i.video ? {
      poster: `/api/content/library/poster?post=${i.post.id}&v=${i.post.updatedAt.getTime()}`, durationSec: i.video.durationSec, projectId: i.video.projectId,
      download: i.video.fileKey ? `/api/files/${i.video.fileKey}` : null,
    } : null,
  }));
  // the headline numbers come from the ONE definition (content/counts.ts), the same as «Очередь» and «План»
  const headline = await contentCounts(businesses ?? s.businesses);
  return { items, total: r.total, counts: r.counts, headline, tags: await listTags(s, businesses) };
}
export type LibraryResponse = Awaited<ReturnType<typeof libraryResponse>>;
