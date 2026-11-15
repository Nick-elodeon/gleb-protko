import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { withTx } from "@/lib/mutate";
import { aiReady } from "@/lib/ai";
import { assertWrite, itemCard, patchExperiment, patchIdea, resolveItemId } from "@/lib/lab";
import { labSession, open, type Ctx } from "../_lib";

/** GET /api/lab/:id (uuid, 7 or E-7) — everything the card shows. */
export const GET = route(async (_req: Request, ctx: Ctx) => {
  const s = await labSession();
  return json({ ...(await itemCard(s, await resolveItemId((await ctx.params).id))), aiAvailable: await aiReady() });
});

const Body = z.object({
  title: z.string().trim().min(1).max(300).optional(), body: z.string().max(4000).optional(),
  business: z.enum(["polar", "homestory"]).nullable().optional(), ownerId: z.string().uuid().nullable().optional(),
  data: z.record(z.string(), z.unknown()).optional(), version: z.number().int().optional(),
});

/** PATCH /api/lab/:id — edit an idea or an experiment. `version` makes a stale edit fail with a clear text. */
export const PATCH = route(async (req: Request, ctx: Ctx) => {
  const { s, id, item, actor } = await open(ctx, true);
  const b = await parseBody(req, Body);
  // Moving a card to another business: the person must be allowed to write there too.
  if (b.business !== undefined && b.business !== item.business) assertWrite(s, { ...item, business: b.business });
  const row = await withTx((tx) => item.kind === "idea"
    ? patchIdea(tx, id, { title: b.title, body: b.body, business: b.business, ownerId: b.ownerId }, actor, b.version)
    : patchExperiment(tx, id, { title: b.title, business: b.business, ownerId: b.ownerId, data: b.data }, actor, b.version));
  return json({ item: row });
});
