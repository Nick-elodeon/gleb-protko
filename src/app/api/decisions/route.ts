import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { getScope } from "@/lib/scope";
import { decisionsFeed, decisionsTabCounts, groupKey, type DecisionTab } from "@/lib/decisions/feed";
import { groupCounts, feedGroupOf } from "@/lib/decisions/groups";

const TABS: DecisionTab[] = ["mine", "mentions", "all", "resolved"];

/**
 * GET /api/decisions?tab=mine|mentions|all|resolved&kind=&business= — лента «Решений» текущего пользователя.
 * Без `business` — бизнес из переключателя в шапке (round 2: при выбранном HomeStory в листе «Ждут меня» был пост Polar).
 * «Ждут меня» при `ui.owner_v2` — те же строки, что число в шапке (`/api/decisions/count`); у каждой строки группа (groups.ts).
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const q = new URL(req.url).searchParams;
  const tab = (TABS as string[]).includes(q.get("tab") ?? "") ? (q.get("tab") as DecisionTab) : "mine";
  const scope = await getScope();
  const business = q.get("business") ?? (scope === "all" ? undefined : scope);
  const v2 = (await loadFeatureFlags().catch(() => ({} as Record<string, unknown>)))["ui.owner_v2"] === true;
  const filters = { kind: q.get("kind") ?? undefined, business, hideUnmet: v2 && tab === "mine" && !q.get("kind") };
  const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 200));
  const [items, counts] = await Promise.all([decisionsFeed(s, tab, filters), decisionsTabCounts(s, filters)]);
  const keys = items.map(groupKey);
  return json({ tab, items: items.slice(0, limit).map((i) => ({ ...i, group: feedGroupOf(groupKey(i)) })), total: items.length, counts, groups: groupCounts(keys) });
});
