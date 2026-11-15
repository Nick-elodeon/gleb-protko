import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { loadTarget } from "@/lib/activity/comments";
import { setWatch, watchState } from "@/lib/activity/subscriptions";
import { withTx } from "@/lib/mutate";

type P = { params: Promise<{ type: string; id: string }> };

/** Watchers (avatars) and the current user's state. */
export const GET = route(async (_req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  await loadTarget(s, { type, id });
  return json(await watchState(s.userId, { type, id }));
});

/** «Следить». */
export const POST = route(async (_req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  await loadTarget(s, { type, id });
  await withTx((tx) => setWatch(tx, s.userId, { type, id }, true));
  return json(await watchState(s.userId, { type, id }));
});

/** «Не следить» (muted: a later mention does not turn it back on silently). */
export const DELETE = route(async (_req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  await loadTarget(s, { type, id });
  await withTx((tx) => setWatch(tx, s.userId, { type, id }, false));
  return json(await watchState(s.userId, { type, id }));
});
