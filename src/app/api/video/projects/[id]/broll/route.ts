import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { brollFromMaterial } from "@/lib/video-editor/broll-clip";
import { insertCheck } from "@/lib/video-editor/insert-gate";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ assetId: z.string().uuid(), start: z.number().min(0).max(3600), len: z.number().min(0.5).max(10) }).strict();
export const maxDuration = 300;

/**
 * GET `?asset=<id>`: may this material go over THIS montage (same business, organic gate)? The editor asks it after a file dropped from
 * the computer was uploaded (09.12 H1): blocked (another brand, rights, hold, health data, minors) is said and not inserted; people in the
 * frame pass (owner 10.12).
 */
export const GET = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  const asset = new URL(req.url).searchParams.get("asset") ?? "";
  if (!/^[0-9a-f-]{36}$/iu.test(asset)) throw new HttpError(400, "Неверный материал.");
  return json(await insertCheck(asset, project.business));
});

/** Own b-roll from «Материалы»: a short clip of a video of this business from `start` (the editor then adds it as an insert). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const b = await parseBody(req, Body);
  // the same gate as the picker (09.12 H1): another brand's file or one that fails the organic gate is never cut into this montage
  const gate = await insertCheck(b.assetId, project.business);
  if (!gate.ok) throw new HttpError(409, gate.text);
  return json(await brollFromMaterial({ assetId: b.assetId, start: b.start, len: b.len, business: project.business, userId: s.userId }));
});
