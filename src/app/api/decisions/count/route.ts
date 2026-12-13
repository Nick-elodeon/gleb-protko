import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getScope } from "@/lib/scope";
import { mineSummary } from "@/lib/decisions/feed";

/**
 * GET /api/decisions/count — «✓ N Ждут меня» в шапке: ровно число строк листа (`/api/decisions?tab=mine`), по группам.
 * Без `business` — бизнес из переключателя в шапке.
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const scope = await getScope();
  const business = new URL(req.url).searchParams.get("business") ?? (scope === "all" ? undefined : scope);
  const hideUnmet = (await loadFeatureFlags().catch(() => ({} as Record<string, unknown>)))["ui.owner_v2"] === true;
  const r = await mineSummary(s, { business, hideUnmet });
  return json({ n: r.total, groups: r.groups });
});
