import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { applyBinding, DEFAULT_PREFIX_RULES, listRules, previewBinding } from "@/lib/ads/binding";
import { asHttp, ownerSession, ownerStepUp } from "../_lib";

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Business = z.enum(["polar", "homestory"]);
const Change = z.discriminatedUnion("type", [
  z.object({ type: z.literal("rule_upsert"), id: z.string().uuid().optional(), pattern: z.string().min(1).max(120), business: Business, priority: z.number().int().min(1).max(1000).optional() }),
  z.object({ type: z.literal("rule_delete"), id: z.string().uuid() }),
  z.object({ type: z.literal("manual_set"), campaignExternalId: z.string().min(1).max(60), business: Business }),
  z.object({ type: z.literal("manual_clear"), campaignExternalId: z.string().min(1).max(60) }),
]);
const Body = z.object({ change: Change, from: Day.optional(), preview: z.boolean().optional(), expectSpendCents: z.number().int().min(0).optional(), stepUpCode: z.string().max(20).optional() });

export const GET = route(async () => { await ownerSession(); return json({ rules: await listRules(), defaults: DEFAULT_PREFIX_RULES }); });

/** POST `{change, preview: true}`: what would move (objects, euro, days). Without `preview`: step-up, then the change and the recount from the date. */
export const POST = route(async (req: Request) => {
  const b = await parseBody(req, Body);
  try {
    if (b.preview) { await ownerSession(); return json({ preview: await previewBinding(b.change, { from: b.from }) }); }
    const s = await ownerStepUp(b.stepUpCode);
    return json({ ok: true, result: await applyBinding(b.change, { actor: userActor(s.userId), from: b.from, expectSpendCents: b.expectSpendCents }) });
  } catch (e) { return asHttp(e); }
});
