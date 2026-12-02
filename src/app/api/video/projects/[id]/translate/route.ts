import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { assertCan } from "@/lib/auth/can";
import { uuidParam } from "@/lib/http";
import { translateLines } from "@/lib/video-editor/translate-captions";

const B = z.object({ lang: z.enum(["lv", "ru", "en"]), lines: z.array(z.string().max(400)).min(1).max(1500) });

/** Caption lines → another language. The editor puts them into its cards (timings, cuts, plaques unchanged) and saves a version. */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("staff");
  await assertVideoEnabled();
  const id = uuidParam((await ctx.params).id);
  const p = await getProject(s, id);
  assertCan(s, "content.write", { business: p.business }, "Недостаточно прав для монтажа видео.");
  const { lang, lines } = B.parse(await req.json());
  return json({ ok: true, lines: await translateLines({ projectId: id, business: p.business, userId: s.userId }, lines, lang) });
});
