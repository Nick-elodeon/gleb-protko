import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject, linkToPost, linkablePosts } from "@/lib/video-editor/service";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const p = await getProject(s, uuidParam((await params).id));
  return json({ postId: p.postId, posts: await linkablePosts(s, p.business) });
});

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, z.object({ postId: z.string().uuid().nullish(), create: z.boolean().optional() }));
  return json(await linkToPost(s, uuidParam((await params).id), b));
});
