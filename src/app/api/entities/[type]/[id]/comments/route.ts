import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { once } from "@/lib/crm/claims";
import { createComment } from "@/lib/activity/comments";
import { activityFeed } from "@/lib/activity/feed";

type P = { params: Promise<{ type: string; id: string }> };

const Body = z.object({
  body: z.string().max(10_000).default(""),
  parentId: z.string().uuid().nullish(),
  mentions: z.array(z.string().uuid()).max(30).optional(),
  refs: z.array(z.object({ type: z.string().max(30), id: z.string().max(200) })).max(20).optional(),
  attachmentIds: z.array(z.string().uuid()).max(20).optional(),
  clientKey: z.string().max(80).optional(),
});

export const GET = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  const cursor = new URL(req.url).searchParams.get("cursor");
  return json(await activityFeed(s, { type, id }, { filter: "comments", cursor }));
});

/** New comment or reply (one level). `@` users must be able to read the object, otherwise 422 with the reason. */
export const POST = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  const { clientKey, ...b } = await parseBody(req, Body);
  const r = await once(clientKey ? `comment:${s.userId}:${clientKey}` : null, async () => ({ comment: await createComment(s, { type, id }, b) }));
  return json(r, 201);
});
