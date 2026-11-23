import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { t } from "@/i18n";
import { FILE_ID_RE, MAX_FILE_BYTES } from "@/lib/import/bitrix/protocol";
import { BitrixFileForm } from "@/lib/import/bitrix/schemas";
import { NoOwnerError, importBitrixFile, importedFileIds } from "@/lib/import/bitrix/files";

/**
 * Файл из Bitrix24 (только владелец): multipart `file` + `ownerKind` (deal | lead | contact | activity), `ownerExternalId`, `fileId`,
 * `name`, `mime`, `label`; до 50 МБ. Ложится в «Файлы» сделки или клиента. Повтор того же `fileId` — `{duplicate: true}`, без второй копии.
 * 409 `no_owner` — сделка или клиент ещё не перенесены. GET `?ids=1,2,disk:3` — какие файлы уже перенесены.
 * Маршрут мимо middleware (как вложения): Next режет тело в middleware на 10 МБ; сессию проверяет requireSession.
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("owner");
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_FILE_BYTES + 1024 * 1024) throw new HttpError(413, t("orders.bitrix.api.fileTooBig"));
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, t("orders.bitrix.api.noFile")); }
  const file = form.get("file");
  if (!(file instanceof Blob) || !file.size) throw new HttpError(400, t("orders.bitrix.api.noFile"));
  if (file.size > MAX_FILE_BYTES) throw new HttpError(413, t("orders.bitrix.api.fileTooBig"));
  const field = (k: string) => { const v = form.get(k); return typeof v === "string" && v.trim() ? v.trim() : undefined; };
  const f = BitrixFileForm.parse({ ownerKind: field("ownerKind"), ownerExternalId: field("ownerExternalId"), fileId: field("fileId"), name: field("name"), mime: field("mime"), label: field("label") });
  try {
    const r = await importBitrixFile(s.userId, {
      ...f, name: f.name ?? (file instanceof File ? file.name : null), mime: f.mime ?? file.type, buf: Buffer.from(await file.arrayBuffer()),
    });
    return json({ ok: true, duplicate: r.status === "duplicate", attachmentId: r.attachmentId, entity: r.entity }, r.status === "saved" ? 201 : 200);
  } catch (e) {
    if (e instanceof NoOwnerError) return json({ error: t("orders.bitrix.api.noOwner"), code: "no_owner" }, 409);
    throw e;
  }
});

export const GET = route(async (req: Request) => {
  await requireSession("owner");
  const ids = (new URL(req.url).searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter((x) => FILE_ID_RE.test(x)).slice(0, 1000);
  return json({ have: await importedFileIds(ids) });
});
