import { z } from "zod";
import { route, json } from "@/lib/http";
import { editorGuard, Biz } from "@/lib/content/editor/guard";
import { lessonsOf, archiveLesson } from "@/lib/content/editor/signals";

export const GET = route(async (req: Request) => {
  const business = Biz.parse(new URL(req.url).searchParams.get("business"));
  await editorGuard(business);
  return json({ lessons: await lessonsOf(business) });
});

/** Switch a lesson off. Switching ON happens only in «Решения» (`content.lesson`). */
export const POST = route(async (req: Request) => {
  const b = z.object({ business: Biz, id: z.string().uuid(), action: z.literal("archive") }).parse(await req.json());
  const { actor } = await editorGuard(b.business, "content.lesson");
  await archiveLesson(b.id, b.business, actor);
  return json({ ok: true });
});
