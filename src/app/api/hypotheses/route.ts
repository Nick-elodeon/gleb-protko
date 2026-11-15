import { labSession } from "../lab/_lib";
import { route, json } from "@/lib/http";
import { withTx, userActor } from "@/lib/mutate";
import { createIdea, loadBoard, stripIdeaPrefix } from "@/lib/lab";

/** The old endpoint of the hypotheses board, kept for old clients: it now reads and writes the lab (/api/lab). */
export const GET = route(async () => json(await loadBoard(await labSession())));

export const POST = route(async (req: Request) => {
  const s = await labSession(true);
  const b = (await req.json()) as { title?: string; ifThen?: string };
  const row = await withTx((tx) => createIdea(tx, { title: stripIdeaPrefix(String(b.title ?? "")), body: b.ifThen }, userActor(s.userId)));
  return json({ ...row, deprecated: "Используйте /api/lab" });
});

const GONE = { error: "Карточки лаборатории теперь меняются в /api/lab: обновите страницу." };
export const PATCH = route(async () => json(GONE, 410));
export const DELETE = route(async () => json(GONE, 410));
