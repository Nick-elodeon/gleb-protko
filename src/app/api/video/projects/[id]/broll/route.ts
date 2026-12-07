import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { brollFromMaterial } from "@/lib/video-editor/broll-clip";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ assetId: z.string().uuid(), start: z.number().min(0).max(3600), len: z.number().min(0.5).max(10) }).strict();
export const maxDuration = 300;

/** Own b-roll from «Материалы»: a short clip of a video of this business from `start` (the editor then adds it as an insert). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const b = await parseBody(req, Body);
  return json(await brollFromMaterial({ assetId: b.assetId, start: b.start, len: b.len, business: project.business, userId: s.userId }));
});
