import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { assertVideoEnabled, manualPack } from "@/lib/video-editor/service";

type Ctx = { params: Promise<{ id: string }> };

/** The manual publication pack (video, caption, hashtags, steps) for the queue. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  return json({ pack: await manualPack(s, uuidParam((await params).id)) });
});
