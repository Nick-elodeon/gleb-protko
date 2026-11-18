import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { userActor } from "@/lib/mutate";
import { importAuctionInsights } from "@/lib/competitors/auction/import";
import { competitorsSession, needC } from "../_lib";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  /** The text of the CSV as the browser read it (UTF-8; a UTF-16 file is decoded in the browser by `FileReader.readAsText`). */
  text: z.string().min(20).max(2_000_000),
  level: z.enum(["account", "campaign", "ad_group", "keyword"]).optional(),
  objectName: z.string().max(200).optional(),
  periodFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  periodTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** Weekly Auction Insights upload (M5-3). A manager of the business or the owner; the file is parsed on the server, an unreadable one is explained, nothing is guessed. */
export const POST = route(async (req: Request) => {
  const s = await competitorsSession();
  const b = await parseBody(req, Body);
  needC(s, "competitors.run", b.business, "Загружать Auction Insights может владелец или менеджер бизнеса.");
  const r = await importAuctionInsights({ business: b.business, data: b.text, level: b.level, objectName: b.objectName, periodFrom: b.periodFrom, periodTo: b.periodTo, actor: userActor(s.userId) });
  return json({ ok: true, ...r }, 201);
});
