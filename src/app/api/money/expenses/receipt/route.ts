import { HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createReceiptDraft } from "@/lib/billing/expenses";
import { LIMIT_FILE } from "@/lib/files/validate";
import { financeSession } from "../../_lib";

export const dynamic = "force-dynamic";

/** Upload a receipt photo / PDF (multipart `file`, optional `business`): makes a draft expense with the file attached. Nothing goes to the AI here. */
export const POST = route(async (req: Request) => {
  const form = await req.formData().catch(() => { throw new HttpError(400, "Файл не получен: выберите фото чека и повторите."); });
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new HttpError(400, "Файл не получен: выберите фото чека и повторите.");
  if (file.size > LIMIT_FILE) throw new HttpError(413, "Файл больше 25 МБ.");
  const b = form.get("business");
  const business = b === "polar" || b === "homestory" ? b : null;
  const s = await financeSession(true, business, "money.expenses");
  const key = typeof form.get("clientKey") === "string" ? String(form.get("clientKey")).slice(0, 80) : null;
  const r = await createReceiptDraft({ buf: Buffer.from(await file.arrayBuffer()), name: file.name, mime: file.type, userId: s.userId, business, clientKey: key && key.length >= 8 ? key : null });
  return json({ id: r.expense.id, attachmentId: r.attachmentId }, 201);
});
