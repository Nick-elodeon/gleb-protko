import { route, json } from "@/lib/http";
import { requireSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { contentOverview } from "@/lib/content/home-overview";

/** GET /api/content/overview?business=polar|homestory|all — the home composer's «Ваша работа» and the two lists (SA `/api/workspaces/[id]/overview`). Read only. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (!can(s, "nav.content")) return json({ error: "Недостаточно прав" }, 403);
  const raw = new URL(req.url).searchParams.get("business");
  const only = raw === "polar" || raw === "homestory" ? raw : "all";
  return json(await contentOverview(s, only));
});
