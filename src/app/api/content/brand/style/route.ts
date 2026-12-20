import { z } from "zod";
import { route, json } from "@/lib/http";
import { guard, BusinessId } from "@/lib/content/carousel/guard";
import { getKit, applyBrandStyle, brandReadinessOf } from "@/lib/content/carousel/brand";
import { learnState, markLearnQueued } from "@/lib/content/style-learn-run";
import { enqueue, Q } from "@/lib/queue";
import { requireSession, HttpError } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { loadFeatureFlags } from "@/lib/auth/flags";

const q = (req: Request) => BusinessId.parse(new URL(req.url).searchParams.get("business") ?? "polar");
const Body = z.discriminatedUnion("action", [
  /** Back to the brand style: owner edits cleared; `learned` picks the learned version in force (null = code default). */
  z.object({ action: z.literal("apply"), learned: z.number().int().min(1).nullable().optional() }),
  /** «Обновить» — learn again from the brand's Instagram now (the weekly run does this by itself). */
  z.object({ action: z.literal("learn") }),
]);

const slim = (l: Awaited<ReturnType<typeof learnState>>) => ({ status: l.status, error: l.error ?? null, applied: l.applied, finishedAt: l.finishedAt ?? null, versions: l.versions.map((v) => ({ v: v.v, at: v.at, source: v.source, posts: v.posts, label: v.label, summary: v.summary })) });

/**
 * The brand style pack in force + the learning state (versions, summaries, best posts). Anyone of the business may LOOK at the style
 * (the card opens from the video screens too); `canWrite` says whether the person may change it (the card shows why not).
 */
export const GET = route(async (req: Request) => {
  const business = q(req);
  const s = await requireSession(); // looking is for every signed-in person of the business; `canWrite` tells the card whether to enable the buttons
  const flags = await loadFeatureFlags();
  if (!flags["content.knowledge"] && !flags["content.video"]) throw new HttpError(404, "Этот раздел выключен");
  if (!s.businesses.includes(business)) throw new HttpError(403, "Недостаточно прав для этого бизнеса");
  const kit = await getKit(business);
  return json({ style: kit.style, customized: kit.styleCustomized, ownerSections: kit.styleOwnerSections, learned: slim(await learnState(business)), canWrite: can(s, "content.write", { business }), name: kit.name });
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
