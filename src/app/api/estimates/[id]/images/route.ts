import { HttpError } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { estimatesSession } from "@/lib/estimates/service";
import { storeEstimateImage } from "@/lib/estimates/assistant";
import { LIMIT_FILE, MB } from "@/lib/files/validate";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/**
 * «Помощник сметы»: a photo of a sketch / measurements for the next request (multipart `file`, JPG / PNG / WEBP / HEIC ≤ 25 MB).
 * Stored private, re-encoded without EXIF → `{image: {id, name, width, height}}`; the id goes into `images` of the request.
 */
export const POST = route(async (req: Request, ctx: Ctx) => {
  const s = await estimatesSession(true);
  const id = uuidParam((await ctx.params).id, "Смета");
  if (Number(req.headers.get("content-length") ?? 0) > LIMIT_FILE + MB) throw new HttpError(413, t("estimates.assistant.err.tooBig"));
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, t("estimates.assistant.err.noFile")); }
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(400, t("estimates.assistant.err.noFile"));
  if (file.size > LIMIT_FILE) throw new HttpError(413, t("estimates.assistant.err.tooBig"));
  return json({ image: await storeEstimateImage(id, { buf: Buffer.from(await file.arrayBuffer()), name: file.name, mime: file.type }, s.userId) }, 201);
});
