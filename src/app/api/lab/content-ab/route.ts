import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { createContentExperiment, attachPost } from "@/lib/lab/content-ab";
import { AB_CHANGES, AB_METRICS } from "@/lib/lab/content-ab-core";
import { labSession } from "../_lib";

const keys = <T extends object>(o: T) => Object.keys(o) as [string, ...string[]];

/** POST /api/lab/content-ab — новый контент-тест A/B (идея → гипотеза → метрика поста → вердикт кодом). `{attach: {itemId, variant, postId|null}}` привязывает пост. */
export const POST = route(async (req: Request) => {
  const s = await labSession(true);
  const raw = await req.clone().json().catch(() => ({}));
  if (raw && typeof raw === "object" && "attach" in raw) {
    const a = await parseBody(new Request(req.url, { method: "POST", body: JSON.stringify((raw as { attach: unknown }).attach) }), z.object({ itemId: z.string(), variant: z.enum(["A", "B"]), postId: z.string().nullable() }));
    return json({ item: await attachPost(s, uuidParam(a.itemId), a.variant, a.postId ? uuidParam(a.postId) : null) });
  }
  const b = await parseBody(req, z.object({
    title: z.string().trim().min(3).max(200), business: z.enum(["polar", "homestory"]),
    change: z.enum(keys(AB_CHANGES)), changeNote: z.string().max(300).optional(), metric: z.enum(keys(AB_METRICS)),
    postAId: z.string().nullable().optional(), postBId: z.string().nullable().optional(),
    minLift: z.number().min(0.01).max(2).optional(), minReach: z.number().int().min(1).optional(), durationDays: z.number().int().min(3).max(60).optional(), because: z.string().max(500).optional(),
  }));
  const item = await createContentExperiment(s, b as never);
  return json({ item }, 201);
});
