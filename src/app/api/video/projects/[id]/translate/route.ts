import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { assertCan } from "@/lib/auth/can";
import { uuidParam } from "@/lib/http";
import { translateCards } from "@/lib/video-editor/translate-captions";

const B = z.object({ lang: z.enum(["lv", "ru", "en"]), lines: z.array(z.string().max(400)).min(1).max(1500), extra: z.array(z.string().max(200)).max(300).default([]),
  /** Polar: the person ticked «клиент согласен, речь можно расшифровать» (or the montage already carries that consent) */
  consent: z.boolean().default(false) });

/** Caption lines → another language. The editor puts them into its cards (timings, cuts, plaques unchanged) and saves a version. */
export const POST = route(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const s = await requireSession("staff");
  await assertVideoEnabled();
  const id = uuidParam((await ctx.params).id);
  const p = await getProject(s, id);
  assertCan(s, "content.write", { business: p.business }, "Недостаточно прав для монтажа видео.");
  const { lang, lines, extra, consent } = B.parse(await req.json());
  const r = await translateCards({ projectId: id, business: p.business, userId: s.userId, consent }, lines, extra, lang);
  return json({ ok: true, lines: r.cards, extra: r.extra });
});
