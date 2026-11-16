import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { listSeoRuns, startSeoAudit } from "@/lib/seo/runs";
import { seoSession } from "./_lib";

export const GET = route(async () => { const s = await seoSession(); return json({ runs: await listSeoRuns(s, null, 30) }); });

/** POST /api/seo `{business, url}` — запустить проверку сайта клиента (повторный клик возвращает идущую). */
export const POST = route(async (req: Request) => {
  const s = await seoSession();
  const b = await parseBody(req, z.object({ business: z.enum(["polar", "homestory"]), url: z.string().trim().min(3).max(2000) }));
  const r = await startSeoAudit(s, b);
  return json({ run: r.run, reused: r.reused }, r.reused ? 200 : 201);
});
