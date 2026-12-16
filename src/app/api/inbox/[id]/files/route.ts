import { HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { sendFiles } from "@/lib/channels/outbound";
import { MEDIA_LIMIT_VIDEO } from "@/lib/channels/media";
import { inboxConversation } from "../_conv";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** Files from the composer (attach button / drag-drop): multipart `file` (one or more) + optional `caption`. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const { s, id } = await inboxConversation((await params).id);
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MEDIA_LIMIT_VIDEO + 1024 * 1024) throw new HttpError(413, "Файлы слишком большие: не больше 25 МБ на файл (видео — 100 МБ).");
  const form = await req.formData().catch(() => { throw new HttpError(400, "Файл не получен: выберите его и повторите."); });
  const files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) throw new HttpError(400, "Файл не получен: выберите его и повторите.");
  const caption = typeof form.get("caption") === "string" ? String(form.get("caption")).slice(0, 1024) : "";
  const list = await Promise.all(files.map(async (f) => ({ buf: Buffer.from(await f.arrayBuffer()), name: f.name || "file", mime: f.type || null })));
  const r = await sendFiles(id, list, caption, { authorId: s.userId });
  return json({ message: r.message });
});
