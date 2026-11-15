import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { loadTarget, referencedBy } from "@/lib/activity/comments";

type P = { params: Promise<{ type: string; id: string }> };

/** «Связано» by `#` references from comments of other objects (reverse index of comments.entity_refs). */
export const GET = route(async (_req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  await loadTarget(s, { type, id });
  return json({ items: await referencedBy(s, { type, id }) });
});
