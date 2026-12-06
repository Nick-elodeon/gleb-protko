import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { importOpenverse, searchOpenverse } from "@/lib/video-editor/openverse";

/** GET ?q= — free catalogue music (Openverse, CC0 / CC BY only). */
export const GET = route(async (req: Request) => {
  await requireSession("viewer");
  await assertVideoEnabled();
  const q = (new URL(req.url).searchParams.get("q") ?? "").slice(0, 100);
  return json({ tracks: await searchOpenverse(q) });
});

const Body = z.object({ business: z.enum(["polar", "homestory"]), id: z.string().uuid() });

/** POST {business, id} — the track goes into the business's music library (once). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  assertCan(s, "content.write", { business: b.business }, "Недостаточно прав для музыки этого бизнеса.");
  return json({ track: await importOpenverse(b.business, b.id, s.userId) }, 201);
});
