import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { hitRate, RateLimited } from "@/lib/links/rate-limit";
import { enqueue, Q } from "@/lib/queue";
import { GOOGLE_SYNC_JOBS } from "@/lib/ads/sync/google";
import { ownerSession } from "../../meta-ads/_lib";

const Body = z.object({ job: z.enum(GOOGLE_SYNC_JOBS as unknown as [string, ...string[]]).default("today"), accountId: z.string().regex(/^\d{10}$/, "Customer ID: 10 цифр").optional() });

/** «Обновить сейчас»: one job to the queue (6 per 10 minutes). The daily operation budget still applies in the worker. */
export const POST = route(async (req: Request) => {
  const s = await ownerSession();
  const b = await parseBody(req, Body);
  const r = await hitRate(`ads-sync-google:${s.userId}`, { max: 6, windowMs: 10 * 60_000 });
  if (!r.ok) throw new RateLimited(r.retryAfterSec);
  await enqueue(Q.adsSyncGoogle, { job: b.job, accountId: b.accountId, manual: true }, { singletonKey: `ads-sync-google:${b.job}:${b.accountId ?? "all"}:manual` });
  return json({ ok: true, queued: b.job });
});
