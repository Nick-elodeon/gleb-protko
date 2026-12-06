import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { recordMontageExport } from "@/lib/video-editor/montage-run";

// SA MG0/MG4/MG5 (PATCH .../montage/runs/[planId]): the editor tells the server this montage was exported — numbers only (final shape,
// the scores shown, 20-bit hashes of the speech words to recognise the published caption). Never blocks the export.
type Ctx = { params: Promise<{ id: string; planId: string }> };
const score = z.number().min(0).max(100).nullable();
const Body = z.object({
  exportSec: z.number().min(0).max(36_000).optional(),
  final: z.object({ outputSec: z.number(), cuts: z.number(), animations: z.number(), zooms: z.number(), captionCards: z.number() }).partial().optional(),
  scores: z.object({ hook: score, tempo: score, sell: score, judge: z.boolean(), tips: z.number().int().min(0).max(20), warnings: z.number().int().min(0).max(20), hookData: z.boolean().optional(), sellData: z.boolean().optional() }).strict().optional(),
  wordSig: z.array(z.number().int().min(0).max(0xfffff)).max(60).optional(),
}).strict();

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const p = await params;
  const project = await getProject(s, uuidParam(p.id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const b = await parseBody(req, Body);
  return json({ ok: await recordMontageExport({ planId: uuidParam(p.planId), business: project.business, ...b }) });
});
