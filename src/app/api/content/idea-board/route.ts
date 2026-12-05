import { route, json } from "@/lib/http";
import { dSession, bizParam } from "../_d";
import { ideaBoard } from "@/lib/content/d/idea-outcomes";

/** GET /api/content/idea-board?business= — «Табло идей»: leaders, data sufficiency per format, recent measurements, posts waiting. Read-only. */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.plan");
  const business = bizParam(s, new URL(req.url).searchParams.get("business"));
  return json({ board: await ideaBoard(s, business) });
});
