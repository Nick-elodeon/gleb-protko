import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject, linkToPost, linkablePosts } from "@/lib/video-editor/service";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const p = await getProject(s, uuidParam((await params).id));
  // The Meta sound of the linked Reel (shown in the publish panel); only when the post is of the same business as the project.
  const [post] = p.postId ? await db().select({ business: schema.posts.business, vo: schema.posts.videoOptions, format: schema.posts.format, status: schema.posts.status }).from(schema.posts).where(eq(schema.posts.id, p.postId)) : [];
  const ok = post && post.business === p.business;
  return json({ postId: p.postId, posts: await linkablePosts(s, p.business), metaAudio: ok ? post.vo?.metaAudio ?? null : null, postStatus: ok ? post.status : null });
});

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, z.object({ postId: z.string().uuid().nullish(), create: z.boolean().optional() }));
  return json(await linkToPost(s, uuidParam((await params).id), b));
});
