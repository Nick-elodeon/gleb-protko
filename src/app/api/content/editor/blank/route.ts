import { z } from "zod";
import { route, json } from "@/lib/http";
import { editorGuard, Biz } from "@/lib/content/editor/guard";
import { createBlankCarousel, BLANK_MAX_SLIDES } from "@/lib/content/editor/blank";

const Body = z.object({ business: Biz, slides: z.number().int().min(1).max(BLANK_MAX_SLIDES), language: z.enum(["lv", "ru", "en"]).default("ru"), title: z.string().trim().max(80).optional(), brief: z.string().trim().max(2000).optional(), assetIds: z.array(z.string().uuid()).max(20).optional(), format: z.enum(["4:5", "1:1", "9:16"]).optional() });

/** «Конструктор»: a carousel without any model; opens in the editor. */
export const POST = route(async (req: Request) => {
  const b = Body.parse(await req.json());
  const { s } = await editorGuard(b.business);
  return json({ ok: true, ...(await createBlankCarousel({ business: b.business, slides: b.slides, language: b.language, userId: s.userId, title: b.title, brief: b.brief, assetIds: b.assetIds, session: s, format: b.format })) });
});
