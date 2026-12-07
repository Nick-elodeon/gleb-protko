import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { claimAutoMontage } from "@/lib/video-editor/auto-montage-claim";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ at: z.string().min(10).max(40) }).strict();

/** The automatic montage of «Ролик из материалов» is claimed once, on the server, before the paid run (any browser, tab or person). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  const b = await parseBody(req, Body);
  return json({ claimed: await claimAutoMontage(project.id, b.at) });
});
