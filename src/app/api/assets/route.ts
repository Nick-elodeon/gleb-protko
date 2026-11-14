import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { ingestBuffer } from "@/lib/assets";
import { enqueue, Q } from "@/lib/queue";

export const maxDuration = 300;

/** Multipart upload of one or more files (field name "files"). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const form = await req.formData();
  const files = form.getAll("files").filter((f): f is File => f instanceof File);
  if (!files.length) throw new HttpError(400, "Нет файлов");
  const out = [];
  for (const f of files) {
    if (f.size > 500 * 1024 * 1024) throw new HttpError(413, `${f.name}: больше 500 МБ`);
    const a = await ingestBuffer({ buf: Buffer.from(await f.arrayBuffer()), mime: f.type, name: f.name, source: "web", userId: s.userId });
    await enqueue(Q.ingestAsset, { assetId: a.id });
    out.push({ id: a.id, kind: a.kind, width: a.width, height: a.height, durationSec: a.durationSec });
  }
  return json({ assets: out });
});
