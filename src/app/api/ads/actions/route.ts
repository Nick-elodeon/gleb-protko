import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { prepareAction } from "@/lib/ads/actions/service";
import { journalRows } from "@/lib/ads/actions/view";
import { marketingScope } from "@/lib/marketing/scope";

const Body = z.union([
  z.object({ objectId: z.string().uuid(), kind: z.enum(["pause", "resume", "keyword_pause"]), untilHours: z.number().int().min(1).max(720).nullable().optional(), why: z.string().max(300).optional() }),
  z.object({ objectId: z.string().uuid(), kind: z.literal("budget"), budgetDailyCents: z.number().int().min(1).max(100_000_000), why: z.string().max(300).optional() }),
  z.object({ objectId: z.string().uuid(), kind: z.literal("negative_add"), text: z.string().min(1).max(80), matchType: z.enum(["PHRASE", "EXACT"]), level: z.enum(["campaign", "ad_group", "shared_set"]), why: z.string().max(300).optional() }),
  z.object({ revertOf: z.string().uuid(), why: z.string().max(300).optional() }),
]);

/** POST: «Подготовить решение» for one cabinet object (rights, scope, limits — inside). Nothing reaches the cabinet here. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = Body.parse(await req.json());
  const p = await prepareAction(s, "revertOf" in b ? { kind: "revert", revertOf: b.revertOf, why: b.why } : b);
  return json({ ok: true, approvalId: p.approvalId, actionId: p.actionId, preview: p.preview, warnings: p.plan.warnings });
});

/** GET: the decision journal of the businesses in scope (`?biz=`). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const ms = await marketingScope(s, new URL(req.url).searchParams.get("biz"));
  return json({ items: await journalRows(s, ms.biz) });
});
