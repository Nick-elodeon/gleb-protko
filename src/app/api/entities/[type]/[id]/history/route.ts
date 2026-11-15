import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { entityHistory } from "@/lib/activity/feed";

type P = { params: Promise<{ type: string; id: string }> };

/** Change history «кто, что, было → стало» (audit_log, formatted). */
export const GET = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  const cursor = new URL(req.url).searchParams.get("cursor");
  if (cursor && isNaN(Date.parse(cursor))) return json({ error: "Неверный курсор. Обновите страницу." }, 400);
  return json(await entityHistory(s, { type, id }, { cursor }));
});
