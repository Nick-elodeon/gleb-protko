import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { previewOn, textsOf } from "@/lib/autopilot/preview";
import { assertContactBiz } from "@/lib/auth/biz-guard";

const Body = z.object({ key: z.string().min(1).max(80), contactId: z.string().uuid(), lang: z.enum(["ru", "lv", "en"]).optional() });

/** Предпросмотр текста процесса на реальном клиенте. Ничего не отправляет. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = Body.parse(await req.json().catch(() => { throw new HttpError(400, "Пустой или повреждённый запрос"); }));
  await assertContactBiz(s, b.contactId);
  try { return json({ preview: await previewOn(b.key, b.contactId, b.lang), texts: await textsOf(b.key) }); } catch (e) { throw new HttpError(404, (e as Error).message); }
});
