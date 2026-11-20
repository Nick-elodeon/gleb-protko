import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { decisionsCount } from "@/lib/decisions/feed";

/** GET /api/decisions/count — бейдж «Решения» и «✓ N» в шапке. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const business = new URL(req.url).searchParams.get("business") ?? undefined;
  return json({ n: await decisionsCount(s, { business, hideUnmet: (await loadFeatureFlags().catch(() => ({} as Record<string, unknown>)))["ui.owner_v2"] === true }) });
});
