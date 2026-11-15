import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { searchRefs } from "@/lib/activity/search";

/** `#` suggestions: `?q=1047` → orders, tasks, deals, clients the user can read. */
export const GET = route(async (req: Request) => {
  const s = await requireSession();
  return json({ items: await searchRefs(s, new URL(req.url).searchParams.get("q") ?? "") });
});
