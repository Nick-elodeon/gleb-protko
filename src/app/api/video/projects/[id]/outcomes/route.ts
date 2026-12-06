import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { readMontageBrandData } from "@/lib/video-editor/montage-run";

/** SA MG5 (GET .../montage/outcomes): what the business's published montages earned, per genre and in all (numbers only). */
export const GET = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  return json(await readMontageBrandData(project.business));
});
