import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { deleteComment, editComment } from "@/lib/activity/comments";

type P = { params: Promise<{ id: string }> };
const Body = z.object({
  body: z.string().max(10_000),
  mentions: z.array(z.string().uuid()).max(30).optional(),
  refs: z.array(z.object({ type: z.string().max(30), id: z.string().max(200) })).max(20).optional(),
});

/** Edit own comment within 15 minutes. */
export const PATCH = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const id = uuidParam((await params).id, "Комментарий");
  return json({ comment: await editComment(s, id, await parseBody(req, Body)) });
});

/** Delete own comment before the first reply («Комментарий удалён» stays in the thread). */
export const DELETE = route(async (_req: Request, { params }: P) => {
  const s = await requireSession();
  const id = uuidParam((await params).id, "Комментарий");
  return json({ comment: await deleteComment(s, id) });
});
