import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { readIntent } from "@/lib/video-editor/intent-ai";

const Body = z.object({ business: z.enum(["polar", "homestory"]), text: z.string().max(2000),
  /** the picked clips in screen order: «за основу второе видео» / a file name / a description is mapped to them */
  clips: z.array(z.object({ name: z.string().max(200), sec: z.number().min(0).max(36000).nullish(), quote: z.string().max(200).nullish() })).max(20).default([]) });

/** «Новый ролик»: what the person's text asks for (whole / cut, plaques, captions, b-roll, languages); the phrase reading when the AI is off. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  assertCan(s, "content.write", { business: b.business }, "Недостаточно прав для монтажа видео.");
  return json(await readIntent(b.text, { business: b.business, userId: s.userId }, undefined, b.clips));
});
