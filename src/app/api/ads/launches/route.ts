import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { marketingScope } from "@/lib/marketing/scope";
import { listLaunches, saveLaunch } from "@/lib/ads/launch/service";

const Body = z.object({
  business: z.enum(["polar", "homestory"]), accountId: z.string().max(40), draftId: z.string().uuid().nullable().optional(), postId: z.string().uuid().nullable().optional(),
  /** Checked inside the service AFTER the rights of the business (`SpecInput`). */
  spec: z.record(z.string(), z.unknown()),
});

/** POST: a new launch draft (nothing reaches Meta). The business of the body is checked first: a person of another business gets 403. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Body);
  const l = await saveLaunch(s, { business: b.business, accountId: b.accountId, draftId: b.draftId ?? null, postId: b.postId ?? null, spec: b.spec as never });
  return json({ ok: true, launch: { id: l.id, status: l.status } }, 201);
});

/** GET: launches of the businesses in scope (`?biz=`). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const ms = await marketingScope(s, new URL(req.url).searchParams.get("biz"));
  const rows = await listLaunches(s, ms.biz);
  return json({ items: rows.map((l) => ({ id: l.id, business: l.business, status: l.status, name: l.spec.campaignName, maxSpendCents: l.maxSpendCents, updatedAt: l.updatedAt })) });
});
