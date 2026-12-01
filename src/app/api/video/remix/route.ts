import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { route, json, parseBody } from "@/lib/http";
import { assertRemixEnabled, createRemixRun, listRemixRuns, remixRunDto } from "@/lib/remix/run";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  materialId: z.string().uuid(),
  language: z.enum(["lv", "ru", "en"]).optional(),
  /** the person allowed the speech to be transcribed for titles (the gate and the Polar rule still decide) */
  aiSpeech: z.boolean().default(false),
  options: z.object({
    recipes: z.array(z.enum(["A", "B", "C"])).min(2).max(3).optional(),
    captions: z.enum(["auto", "on", "off"]).optional(),
    order: z.enum(["auto", "original"]).optional(),
    pauses: z.enum(["keep", "trim"]).optional(),
  }).default({}),
});

/** «Ремикс»: an own pool video → 2–3 different draft video projects of the same business (built in the worker). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  await assertRemixEnabled();
  const b = await parseBody(req, Body);
  const run = await createRemixRun(s, b);
  return json({ run: remixRunDto(run) });
});

/** Recent runs of the businesses the person may edit (`?business=` narrows). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  await assertRemixEnabled();
  const biz = new URL(req.url).searchParams.get("business");
  const runs = await listRemixRuns(s, biz === "polar" || biz === "homestory" ? biz : null);
  return json({ runs: runs.map(remixRunDto) });
});
