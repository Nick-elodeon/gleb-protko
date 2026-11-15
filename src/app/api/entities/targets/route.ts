import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { cameraTargets, searchRefs } from "@/lib/activity/search";

/** «К чему?» for the camera slot: my open tasks and orders; `?q=` searches like `#`. */
export const GET = route(async (req: Request) => {
  const s = await requireSession();
  const q = new URL(req.url).searchParams.get("q");
  return json({ items: q ? await searchRefs(s, q, 10) : await cameraTargets(s) });
});
