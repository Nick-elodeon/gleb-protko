import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { judgeMontage } from "@/lib/video-editor/montage-judge";

// SA MG4 (POST .../montage/judge): the optional reviewer of the montage scores. Free, text only (never the video, the audio or frames).
type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ language: z.enum(["ru", "en", "lv"]).default("ru"), hookText: z.string().max(800), bodyText: z.string().max(3000) }).strict();

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const b = await parseBody(req, Body);
  return json(await judgeMontage({ ...b, business: project.business, projectId: project.id, userId: s.userId }));
});
