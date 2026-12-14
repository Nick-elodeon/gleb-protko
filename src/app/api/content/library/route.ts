import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { dSession, bizParam } from "../_d";
import { libraryProgress, createTag, renameTag, deleteTag, organize, bestPosts } from "@/lib/content/d/library";
import { libraryResponse } from "@/lib/content/d/library-response";

const csv = (v: string | null) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);

/** GET /api/content/library?archived=1&business=&status=&format=&tag=&favorite=1&q=&asset=&pillar=&from=&to=&sort=new|old|attention|date&offset= ; `?view=best&business=` the best posts; `?view=progress&ids=a,b` the live state of building cards. */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.library");
  const q = new URL(req.url).searchParams;
  if (q.get("view") === "best") return json({ best: await bestPosts(s, bizParam(s, q.get("business"))) });
  if (q.get("view") === "progress") return json({ progress: await libraryProgress(s, csv(q.get("ids")) ?? []) });
  return json(await libraryResponse(s, q));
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
