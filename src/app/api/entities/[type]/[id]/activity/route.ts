import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { activityFeed } from "@/lib/activity/feed";
import type { ActivityFilter } from "@/lib/activity/types";

type P = { params: Promise<{ type: string; id: string }> };
const FILTERS: ActivityFilter[] = ["all", "comments", "changes", "files", "client", "auto"];

/** «Активность» of any registered entity: `?filter=all|comments|changes|files|client|auto&cursor=<iso>` (contract 1B). */
export const GET = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  const q = new URL(req.url).searchParams;
  const f = q.get("filter") as ActivityFilter | null;
  const cursor = q.get("cursor");
  if (cursor && isNaN(Date.parse(cursor))) return json({ error: "Неверный курсор ленты. Обновите страницу." }, 400);
  return json(await activityFeed(s, { type, id }, { filter: f && FILTERS.includes(f) ? f : "all", cursor }));
});
