import { requireSession } from "@/lib/auth";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { route, json, uuidParam } from "@/lib/http";
import { assertRemixEnabled, getRemixRun, remixRunDto } from "@/lib/remix/run";

type Ctx = { params: Promise<{ id: string }> };

/** State of one run (the page polls it): stage, progress, built versions with links to their projects. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  await assertRemixEnabled();
  return json({ run: remixRunDto(await getRemixRun(s, uuidParam((await params).id))) });
});
