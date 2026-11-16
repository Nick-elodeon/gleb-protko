import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { UserError } from "@/lib/crm/errors";
import { importAdRows, normalizeRow, parseAdsCsv, MAX_CSV_BYTES } from "@/lib/ads";
import { adsSession } from "../_lib";

const Biz = z.enum(["polar", "homestory"]).nullable();

/** POST /api/ads/import — multipart (file, business) или JSON `{ business, row }` (ручной ввод одной строки). Токен не нужен. */
export const POST = route(async (req: Request) => {
  const s = await adsSession("ads.analyze");
  const ct = req.headers.get("content-type") ?? "";
  const pickBusiness = (raw: unknown) => {
    const b = Biz.parse(raw === "" || raw === "none" || raw === undefined ? null : raw);
    if (b && !s.businesses.includes(b)) throw new HttpError(403, "Нет доступа к этому бренду.");
    if (!b && s.businesses.length < 2) throw new UserError("Выберите бренд: без него данные видны только владельцу обоих брендов.", 422);
    return b;
  };
  if (ct.startsWith("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) throw new UserError("Выберите файл CSV.", 422);
    if (file.size > MAX_CSV_BYTES) throw new UserError("Файл больше 5 МБ. Выгрузите отчёт за меньший период.", 422);
    const parsed = parseAdsCsv(new Uint8Array(await file.arrayBuffer()));
    const business = pickBusiness(form.get("business"));
    if (form.get("preview") === "1") return json({ preview: true, rows: parsed.rows.length, issues: parsed.issues.slice(0, 20), skipped: parsed.skipped, currency: parsed.currency, headers: parsed.headers });
    if (!parsed.rows.length) throw new UserError(parsed.headers.missingRequired.length ? `В файле нет нужных столбцов: ${parsed.headers.missingRequired.join(", ")}.` : "В файле нет подходящих строк.", 422);
    const result = await importAdRows(parsed.rows, { business });
    return json({ ...result, issues: parsed.issues.slice(0, 20), skipped: parsed.skipped });
  }
  const b = await parseBody(req, z.object({ business: Biz, row: z.record(z.string(), z.union([z.string(), z.number(), z.null()])) }));
  const business = pickBusiness(b.business);
  const n = normalizeRow(b.row);
  if ("problem" in n) throw new UserError(n.problem, 422);
  return json(await importAdRows([n.row], { business }));
});
