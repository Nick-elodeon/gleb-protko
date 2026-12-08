import { requireSession, HttpError } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { assertVideoEnabled, attachExport } from "@/lib/video-editor/service";

type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 300;

/**
 * multipart: `file` (the MP4 the browser rendered), `version` (document version it was made from), optional `toPost` (1 / 0).
 * Bypasses the middleware body limit (see its matcher): the session is checked here.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const form = await req.formData();
  const f = form.get("file");
  if (!(f instanceof File)) throw new HttpError(400, "Файл не получен.");
  const r = await attachExport(s, uuidParam((await params).id), { buf: Buffer.from(await f.arrayBuffer()), mime: f.type || "video/mp4", name: f.name, version: Number(form.get("version")),
    // «Заменить в посте» (1) / «Сохранить только в проекте» (0); absent = the server decides by the post status (never a ready/approved/scheduled one)
    ...(form.get("toPost") === "1" ? { toPost: true } : form.get("toPost") === "0" ? { toPost: false } : {}) });
  return json(r);
});
