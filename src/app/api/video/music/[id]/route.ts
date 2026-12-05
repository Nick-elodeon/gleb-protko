import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { deleteTrack, updateTrack } from "@/lib/video-editor/music-library";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({ name: z.string().max(200).optional(), tags: z.array(z.string().max(60)).max(20).optional(), isDefault: z.boolean().optional() });

/** Rename, change tags, mark / unmark as the default of the business. The service checks the track's business and content.write. */
export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const id = uuidParam((await params).id);
  return json({ track: await updateTrack(s, id, await parseBody(req, Body)) });
});

/** Soft delete (the file stays in storage, hidden; projects that referenced it fall back to «подключите трек»). */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  await deleteTrack(s, uuidParam((await params).id));
  return json({ ok: true });
});
