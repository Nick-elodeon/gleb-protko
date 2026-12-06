import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { FROM_MATERIALS, fromMaterialsState, startFromMaterials } from "@/lib/video-editor/from-materials";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  materialIds: z.array(z.string().uuid()).min(1).max(FROM_MATERIALS.maxClips),
  language: z.enum(["lv", "ru", "en"]),
  request: z.string().trim().min(3).max(2000),
  /** the person confirmed the frames and the speech of these videos may be shown to the AI */
  aiConsent: z.boolean().default(false),
  /** Polar: the client agreed that the speech may be transcribed by the AI (one tick; kept in the task and the montage) */
  speechConsent: z.boolean().default(false),
  deviceWords: z.record(z.string().uuid(), z.array(z.object({ text: z.string().max(80), start: z.number().min(0).max(3600), end: z.number().min(0).max(3600) })).max(3000)).optional(),
});

/** «Ролик из материалов»: Claude picks the pieces of several long pool videos; the draft (≤ 60 s) opens in the editor. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  assertCan(s, "content.write", { business: b.business }, "Недостаточно прав для монтажа видео.");
  return json({ jobId: startFromMaterials(s, b) });
});

/** Job status: running (stage), done (project link) or error (text for the person). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const st = fromMaterialsState(new URL(req.url).searchParams.get("job") ?? "", s.userId);
  if (!st) throw new HttpError(404, "Сборка не найдена (сервер перезапускался?). Запустите ещё раз.");
  return json(st);
});
