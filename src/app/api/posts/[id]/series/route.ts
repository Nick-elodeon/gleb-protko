import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { SeriesSpecSchema, StickerSchema } from "@/lib/content/series/schema";
import { approveSeries, createSeries, deleteInSeries, retimeInSeries, seriesInfo } from "@/lib/content/series/service";

type Ctx = { params: Promise<{ id: string }> };

/** GET: the series of this post — its rule, every made post and how many posts each choice («Только эту / Эту и следующие / Всю серию») changes. */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  const { id } = await params;
  return json(await seriesInfo(s, id));
});

const Scope = z.enum(["one", "following", "all"]);
const Body = z.discriminatedUnion("action", [
  /** «Когда выйдет → Повторять / Несколько дат»: this post is the first; the others are made as their own posts */
  z.object({
    action: z.literal("create"), spec: SeriesSpecSchema, approve: z.boolean().default(true),
    channels: z.array(z.string().regex(/^(manual:)?(instagram|facebook|threads)$/)).max(6).optional(), format: z.enum(["feed", "story"]).optional(),
    storySticker: StickerSchema.nullable().optional(),
  }),
  z.object({ action: z.literal("delete"), scope: Scope }),
  z.object({ action: z.literal("retime"), scope: z.enum(["following", "all"]), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }),
  z.object({ action: z.literal("approve") }),
]);

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const b = await parseBody(req, Body);
  switch (b.action) {
    case "create": return json({ ok: true, ...(await createSeries(s, id, { spec: b.spec, approve: b.approve, channels: b.channels, format: b.format, storySticker: b.storySticker })) });
    case "delete": return json({ ok: true, ...(await deleteInSeries(s, id, b.scope)) });
    case "retime": return json({ ok: true, ...(await retimeInSeries(s, id, b.scope, b.time)) });
    case "approve": return json({ ok: true, ...(await approveSeries(s, id)) });
  }
});
