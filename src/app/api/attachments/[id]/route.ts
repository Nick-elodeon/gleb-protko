import { z } from "zod";
import { getSession, requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { serveAttachment } from "@/lib/files/attachments";
import { deleteAttachment, serveThumb, updateAttachment } from "@/lib/activity/files";

type P = { params: Promise<{ id: string }> };

/** Private attachment: session + can("attachment.read"); `?download=1` forces a download, `?thumb=1` — 320 px preview. */
export async function GET(req: Request, { params }: P) {
  const { id } = await params;
  const q = new URL(req.url).searchParams;
  const session = await getSession();
  if (q.get("thumb") === "1") return serveThumb(session, id);
  return serveAttachment(session, id, { download: q.get("download") === "1" });
}

const Patch = z.object({ tag: z.string().max(40).nullish(), label: z.string().max(200).nullish(), clientVisible: z.boolean().optional() });

/** Tag, caption, «Показать клиенту» (order/quote only; UI hidden until wave 4). */
export const PATCH = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  return json({ attachment: await updateAttachment(s, uuidParam((await params).id, "Файл"), await parseBody(req, Patch)) });
});

/** Soft delete; «Вернуть» → POST /api/attachments/:id/restore. */
export const DELETE = route(async (_req: Request, { params }: P) => {
  const s = await requireSession();
  return json(await deleteAttachment(s, uuidParam((await params).id, "Файл")));
});
