import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { hitRate, RateLimited } from "@/lib/links/rate-limit";
import { listOffice, startOffice, OFFICE_PERIODS } from "@/lib/ads/office/run";
import { googleSession } from "../_lib";

const Start = z.object({ business: z.enum(["polar", "homestory"]), p: z.enum(OFFICE_PERIODS).optional(), force: z.boolean().optional() });

/** GET `?biz=`: stored reports of «Офис маркетологов» of one business (newest first). */
export const GET = route(async (req: Request) => {
  const s = await googleSession("ads.google");
  const biz = z.enum(["polar", "homestory"]).parse(new URL(req.url).searchParams.get("biz"));
  const rows = await listOffice(s, biz);
  return json({ reports: rows.map((r) => ({ id: r.id, status: r.status, periodFrom: r.periodFrom, periodTo: r.periodTo, mode: r.mode, costCents: r.costCents, createdAt: r.createdAt })) });
});

/**
 * POST: start the office for one business and period. The same numbers return the stored report (`cached`); `force` («Пересчитать»)
 * makes a new one. A run of the same period in progress is returned, not doubled. Nothing is written to the cabinet.
 */
export const POST = route(async (req: Request) => {
  const s = await googleSession("ads.google");
  const b = await parseBody(req, Start);
  if (b.force) {
    const r = await hitRate(`ads-office:${s.userId}`, { max: 6, windowMs: 60 * 60_000 });
    if (!r.ok) throw new RateLimited(r.retryAfterSec);
  }
  const r = await startOffice(s, b);
  return json({ id: r.report.id, status: r.report.status, cached: r.cached, reused: r.reused }, r.cached || r.reused ? 200 : 201);
});
