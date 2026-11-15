import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { requestMove } from "@/lib/lab";
import { open, type Ctx } from "../../_lib";

const Body = z.object({
  to: z.enum(["plan", "running", "result", "decision", "closed", "cancelled"]), reason: z.string().max(500).nullish(),
  decision: z.enum(["scale", "iterate", "kill"]).nullish(),
});

/** POST /api/lab/:id/move — the machine of SPEC §4.7. 409 with the reason when the move is not allowed; `applied:false` when it went to «Решения». */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const { s, id } = await open(ctx, true);
  const b = await parseBody(req, Body);
  return json(await requestMove(s, id, b.to, { reason: b.reason ?? null, decision: b.decision ?? null }));
});
