import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { getKit, applyBrandStyle, brandReadinessOf } from "@/lib/content/carousel/brand";
import { learnState, markLearnQueued } from "@/lib/content/style-learn-run";
import { enqueue, Q } from "@/lib/queue";

const q = (req: Request) => BusinessId.parse(new URL(req.url).searchParams.get("business") ?? "polar");
const Body = z.discriminatedUnion("action", [
  /** Back to the brand style: owner edits cleared; `learned` picks the learned version in force (null = code default). */
  z.object({ action: z.literal("apply"), learned: z.number().int().min(1).nullable().optional() }),
  /** «Обновить» — learn again from the brand's Instagram now (the weekly run does this by itself). */
  z.object({ action: z.literal("learn") }),
]);

/** The brand style pack in force + the learning state (versions, summaries, best posts). */
export const GET = route(async (req: Request) => {
  const business = q(req);
  await guard(business, "content.knowledge");
  const kit = await getKit(business);
  return json({ style: kit.style, customized: kit.styleCustomized, ownerSections: kit.styleOwnerSections, learned: await learnState(business) });
});

export const POST = route(async (req: Request) => {
  const business = q(req);
  const { actor } = await guard(business, "content.knowledge");
  const b = Body.parse(await req.json().catch(() => ({ action: "apply" })));
  if (b.action === "learn") {
    await markLearnQueued(business);
    await enqueue(Q.learnStyle, { business, actorId: actor.id ?? null }, { singletonKey: `learn-style:${business}` });
    return json({ queued: true, learned: await learnState(business) });
  }
  const kit = await applyBrandStyle(business, actor, { learned: b.learned });
  return json({ kit, readiness: await brandReadinessOf(business), learned: await learnState(business) });
});
