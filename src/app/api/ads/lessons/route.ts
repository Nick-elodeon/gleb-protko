import { z } from "zod";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { listAdLessons, proposeLesson } from "@/lib/ads";
import { adsSession } from "../_lib";

export const GET = route(async () => { const s = await adsSession("ads.read", true); return json({ items: await listAdLessons(s) }); });

/** POST /api/ads/lessons `{backtestId}` — предложить урок (идёт на согласование `content.lesson`). */
export const POST = route(async (req: Request) => {
  const s = await adsSession("ads.analyze", true);
  const b = await parseBody(req, z.object({ backtestId: z.string() }));
  return json(await proposeLesson(s, uuidParam(b.backtestId)), 201);
});
