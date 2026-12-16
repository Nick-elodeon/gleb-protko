import { HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { calcContext, createEstimate, estimateFor, estimatesSession } from "@/lib/estimates/service";
import { newDoc } from "@/lib/estimates/blank";
import { proposeAssistant, storeEstimateImage } from "@/lib/estimates/assistant";
import { ASSISTANT_MAX_IMAGES, ASSISTANT_MAX_TEXT } from "@/lib/estimates/assistant-types";
import { LIMIT_FILE } from "@/lib/files/validate";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
export const maxDuration = 150;

/**
 * «Сделать смету» with photos of a sketch (owner 16.12): ONE request creates the estimate, stores the photos (private, no EXIF), and asks the
 * assistant about them (the photos go to the model with the optional comment). The answer is a proposal «было → стало» waiting in the
 * estimate's assistant chat for «Применить»; nothing is applied by itself. multipart: `file` × 1..4, `text` (optional comment).
 * If the assistant fails the estimate and the photos stay (`proposal: null`, `error`): the person opens it and asks again.
 */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, t("estimates.photo.err.noPhoto")); }
  const files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0).slice(0, ASSISTANT_MAX_IMAGES);
  const comment = String(form.get("text") ?? "").trim().slice(0, ASSISTANT_MAX_TEXT);
  if (!files.length) throw new HttpError(400, t("estimates.photo.err.noPhoto"));
  if (files.some((f) => f.size > LIMIT_FILE)) throw new HttpError(413, t("estimates.assistant.err.tooBig"));
  const { rules } = await calcContext();
  const e = await createEstimate({ doc: newDoc({}, rules), source: "manual", sourceText: "", orderId: null, contactId: null }, { id: s.userId });
  const ids: string[] = [];
  for (const f of files) ids.push((await storeEstimateImage(e.id, { buf: Buffer.from(await f.arrayBuffer()), name: f.name, mime: f.type }, s.userId)).id);
  let proposal = null, error: string | null = null;
  try {
    proposal = (await proposeAssistant(e.id, { text: comment || t("estimates.photo.defaultText"), images: ids, rev: e.rev }, s.userId)).proposal;
  } catch (err) { error = (err as Error).message; }
  return json({ estimate: estimateFor(s, e), images: ids, proposal, error }, 201);
});
