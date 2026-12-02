import { z } from "zod";
import { route, json } from "@/lib/http";
import { getOffice } from "@/lib/ads/office/run";
import { googleSession } from "../../_lib";

/** GET: progress of one report (the screen polls it while the office works). Another business's report is «not found». */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await googleSession("ads.google");
  const { id } = await ctx.params;
  const r = await getOffice(s, z.string().uuid().parse(id));
  return json({ id: r.id, status: r.status, progress: r.progress, stage: r.stage, error: r.error, costCents: r.costCents });
});
