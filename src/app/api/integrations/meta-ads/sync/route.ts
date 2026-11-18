import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { hitRate, RateLimited } from "@/lib/links/rate-limit";
import { enqueue, Q } from "@/lib/queue";
import { SYNC_JOBS } from "@/lib/ads/sync";
import { ownerSession } from "../_lib";

const Body = z.object({ job: z.enum(SYNC_JOBS as unknown as [string, ...string[]]).default("today"), accountId: z.string().max(60).optional() });

/** «Обновить сейчас»: queue one job (rate limit: 6 per 10 minutes). The sync itself runs in the worker, never in the request. */
export const POST = route(async (req: Request) => {
  const s = await ownerSession();
  const b = await parseBody(req, Body);
  const r = await hitRate(`ads-sync:${s.userId}`, { max: 6, windowMs: 10 * 60_000 });
  if (!r.ok) throw new RateLimited(r.retryAfterSec);
  await enqueue(Q.adsSyncMeta, { job: b.job, accountId: b.accountId }, { singletonKey: `ads-sync:${b.job}:${b.accountId ?? "all"}:manual` });
  return json({ ok: true, queued: b.job });
});
