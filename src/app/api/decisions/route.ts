import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { decisionsFeed, decisionsTabCounts, type DecisionTab } from "@/lib/decisions/feed";

const TABS: DecisionTab[] = ["mine", "mentions", "all", "resolved"];

/** GET /api/decisions?tab=mine|mentions|all|resolved&kind=&business= — лента «Решений» текущего пользователя. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const q = new URL(req.url).searchParams;
  const tab = (TABS as string[]).includes(q.get("tab") ?? "") ? (q.get("tab") as DecisionTab) : "mine";
  const filters = { kind: q.get("kind") ?? undefined, business: q.get("business") ?? undefined };
  const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 200));
  const [items, counts] = await Promise.all([decisionsFeed(s, tab, filters), decisionsTabCounts(s, filters)]);
  return json({ tab, items: items.slice(0, limit), total: items.length, counts });
});
