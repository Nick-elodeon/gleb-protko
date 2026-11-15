import { requireSession } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { restoreAttachment } from "@/lib/activity/files";

export const POST = route(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const s = await requireSession();
  return json(await restoreAttachment(s, uuidParam((await params).id, "Файл")));
});
