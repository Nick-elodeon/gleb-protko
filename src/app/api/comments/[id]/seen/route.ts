import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { markSeen } from "@/lib/activity/comments";

/** «✓ Видел». */
export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession();
  const c = await markSeen(s, uuidParam((await params).id, "Комментарий"));
  return json({ seenBy: c.seenBy });
});
