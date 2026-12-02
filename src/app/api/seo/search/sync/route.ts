import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { sitesOf } from "@/lib/search/gsc-sync";
import { saConfigured } from "@/lib/search/google-sa";
import { enqueue, Q } from "@/lib/queue";
import { needBiz, searchSession } from "../_lib";

/** POST /api/seo/search/sync `{business}` — read Search Console again for this brand's site now (the queue, not the request, calls Google). */
export const POST = route(async (req: Request) => {
  const s = await searchSession();
  const b = await parseBody(req, z.object({ business: z.enum(["polar", "homestory"]) }));
  needBiz(s, b.business);
  if (!(await saConfigured())) throw new HttpError(409, "Google ещё не подключён: файл ключа сервисного аккаунта не указан.");
  const sites = (await sitesOf(b.business)).filter((x) => x.status !== "paused");
  if (!sites.length) throw new HttpError(409, "К этому бренду не подключён сайт в Search Console.");
  for (const site of sites) await enqueue(Q.gscSync, { siteId: site.id }, { singletonKey: `gsc:${site.id}` });
  return json({ queued: sites.length }, 202);
});
