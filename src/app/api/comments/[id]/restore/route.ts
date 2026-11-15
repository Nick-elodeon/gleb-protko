import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { restoreComment } from "@/lib/activity/comments";

/** «Вернуть» a deleted comment (undo toast). */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession();
  return json({ comment: await restoreComment(s, uuidParam((await params).id, "Комментарий")) });
});
