import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { dSession, bizParam } from "../_d";
import { thumbKeys, libraryList, libraryProgress, listTags, createTag, renameTag, deleteTag, organize, bestPosts } from "@/lib/content/d/library";
import { LIBRARY_SORTS, type LibrarySort } from "@/lib/content/d/library-status";
import type { Business } from "@/lib/db/schema";

const csv = (v: string | null) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);

/** GET /api/content/library?archived=1&business=&status=&format=&tag=&favorite=1&q=&asset=&pillar=&from=&to=&sort=new|old|attention|date&offset= ; `?view=best&business=` the best posts; `?view=progress&ids=a,b` the live state of building cards. */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.library");
  const q = new URL(req.url).searchParams;
  if (q.get("view") === "best") return json({ best: await bestPosts(s, bizParam(s, q.get("business"))) });
  if (q.get("view") === "progress") return json({ progress: await libraryProgress(s, csv(q.get("ids")) ?? []) });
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
  return json({ items, total: r.total, counts: r.counts, tags: await listTags(s, businesses) });
});

const Biz = z.enum(["polar", "homestory"]);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("favorite"), ids: z.array(z.string().uuid()).min(1).max(100), on: z.boolean() }),
  z.object({ action: z.literal("addTag"), ids: z.array(z.string().uuid()).min(1).max(100), tagId: z.string().uuid() }),
  z.object({ action: z.literal("removeTag"), ids: z.array(z.string().uuid()).min(1).max(100), tagId: z.string().uuid() }),
  z.object({ action: z.literal("delete"), ids: z.array(z.string().uuid()).min(1).max(100) }),
  z.object({ action: z.literal("restore"), ids: z.array(z.string().uuid()).min(1).max(100) }),
  z.object({ action: z.literal("archive"), ids: z.array(z.string().uuid()).min(1).max(100), on: z.boolean() }),
  z.object({ action: z.literal("createTag"), business: Biz, name: z.string().min(1).max(60), color: z.string().max(20).nullable().optional() }),
  z.object({ action: z.literal("renameTag"), id: z.string().uuid(), name: z.string().min(1).max(60) }),
  z.object({ action: z.literal("deleteTag"), id: z.string().uuid() }),
]);

export const POST = route(async (req: Request) => {
  const s = await dSession("content.library", true);
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "favorite": return json(await organize(s, b.ids, { op: b.on ? "favorite" : "unfavorite" }));
    case "addTag": return json(await organize(s, b.ids, { op: "addTag", tagId: b.tagId }));
    case "removeTag": return json(await organize(s, b.ids, { op: "removeTag", tagId: b.tagId }));
    case "delete": return json(await organize(s, b.ids, { op: "delete" }));
    case "restore": return json(await organize(s, b.ids, { op: "restore" }));
    case "archive": return json(await organize(s, b.ids, { op: b.on ? "archive" : "unarchive" }));
    case "createTag": return json({ tag: await createTag(s, b.business, b.name, b.color) });
    case "renameTag": return json({ tag: await renameTag(s, b.id, b.name) });
    case "deleteTag": await deleteTag(s, b.id); return json({ ok: true });
  }
});
