import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { listenMaterials } from "@/lib/video-editor/listen";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  materialIds: z.array(z.string().uuid()).max(20),
  /** «Язык видео»: the language spoken in the clips (absent: recognised from the sound) */
  speechLanguage: z.enum(["lv", "ru", "en"]).optional(),
});

/**
 * Owner 13.12 («Новый ролик», «Реализовать»): what each picked video is — talks (with a short quote) or b-roll — from what the server already
 * heard; the rest are listened to in the background and the screen asks again («Слушаю видео 3/7…»). The build reuses all of it.
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  assertCan(s, "content.write", { business: b.business }, "Недостаточно прав для монтажа видео.");
  return json(await listenMaterials(s, b.business, b.materialIds, b.speechLanguage ?? null));
});
