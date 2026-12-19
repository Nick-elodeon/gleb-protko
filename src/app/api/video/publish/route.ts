import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { publishInfo, publishState, startPublish, suggestCaption } from "@/lib/video-editor/video-publish";

const Business = z.enum(["polar", "homestory"]);
const Lang = z.enum(["lv", "ru", "en"]);
const Info = z.object({ business: Business });
const Caption = z.object({ business: Business, projectId: z.string().uuid().optional(), sourceAssetId: z.string().uuid().optional(), language: Lang.optional() });
const Start = z.object({ business: Business, assetId: z.string().uuid(), caption: z.string().max(2200).default(""), language: Lang.optional() });

/**
 * `?what=info&business=` — networks / rights / slot of the publish window; `?what=caption&business=&projectId|sourceAssetId=` — the suggested
 * caption; `?what=post&id=` — where the post stands (rendering → ready). Nothing is published here.
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const q = Object.fromEntries(new URL(req.url).searchParams);
  if (q.what === "post") return json(await publishState(s, z.string().uuid().parse(q.id)));
  if (q.what === "caption") return json(await suggestCaption(s, Caption.parse(q)));
  return json(await publishInfo(s, Info.parse(q).business));
});

/** Makes the Reels post of a finished video and starts its render. The approval itself is the person's press (the post's own `approve`). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  return json(await startPublish(s, await parseBody(req, Start)));
});
