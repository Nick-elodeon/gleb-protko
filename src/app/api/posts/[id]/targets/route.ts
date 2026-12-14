import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { assertBiz } from "@/lib/auth/biz-guard";
import { getPost } from "@/lib/posts";
import { publishTargets } from "@/lib/content/publish/targets";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/posts/:id/targets?format=feed|story — «Куда опубликовать» of the one «Когда выпустить?» window (read only: nothing is queued). */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await ctx.params).id);
  assertBiz(s, (await getPost(id)).business);
  const { business: _b, ...out } = await publishTargets(id, new URL(req.url).searchParams.get("format"));
  void _b;
  return json(out);
});
