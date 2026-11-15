import { z } from "zod";
import { HttpError, requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { once } from "@/lib/crm/claims";
import { listAttachments, toDTO, uploadAttachment } from "@/lib/activity/files";
import { finalizePresigned } from "@/lib/activity/presign";
import { usersByIds } from "@/lib/activity/subscriptions";
import { LIMIT_VIDEO, MB } from "@/lib/files/validate";

type P = { params: Promise<{ type: string; id: string }> };

/** Files of an entity: `?tag=Замер&preset=order`. */
export const GET = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  const q = new URL(req.url).searchParams;
  return json(await listAttachments(s, { type, id }, { tag: q.get("tag"), preset: q.get("preset") ?? undefined }));
});

const Finalize = z.object({ key: z.string().max(200), token: z.string().max(200), name: z.string().max(255), tag: z.string().max(40).nullish() });

/**
 * Upload: multipart `file` (+ `tag`, `label`, `commentId`, `checklistItemId`, `clientKey`) up to 25 МБ (video 500 МБ),
 * or JSON `{key, token, name, tag}` to finalize a presigned video upload.
 */
export const POST = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  const ct = req.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    const b = Finalize.parse(await req.json());
    const { attachment, asset, row } = await finalizePresigned(s, { type, id }, b);
    return json({ attachment: toDTO(s, attachment, asset, await usersByIds([s.userId]), row, type) }, 201);
  }
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > LIMIT_VIDEO + MB) throw new HttpError(413, "Файл больше 500 МБ. Сожмите его или загрузите ссылкой.");
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, "Файл не получен. Выберите файл и повторите."); }
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "Файл не получен. Выберите файл и повторите.");
  const str = (k: string) => { const v = form.get(k); return typeof v === "string" && v.trim() ? v.trim() : null; };
  const uuidOrNull = (k: string) => { const v = str(k); return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null; };
  const clientKey = str("clientKey");
  const r = await once(clientKey ? `att:${s.userId}:${clientKey}` : null, async () => ({
    attachment: await uploadAttachment(s, { type, id }, {
      buf: Buffer.from(await file.arrayBuffer()), name: file.name, mime: file.type, tag: str("tag"), label: str("label"),
      commentId: uuidOrNull("commentId"), checklistItemId: uuidOrNull("checklistItemId"),
    }),
  }));
  return json(r, 201);
});
