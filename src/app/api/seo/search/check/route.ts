import { route, json } from "@/lib/http";
import { checkAccess } from "@/lib/search/setup";
import { needOwner, searchSession } from "../_lib";

/** POST /api/seo/search/check — the owner's «Проверить доступ»: one Search Console call + the Keyword Planner constants (2 operations). */
export const POST = route(async () => {
  const s = await searchSession();
  needOwner(s);
  return json(await checkAccess());
});
