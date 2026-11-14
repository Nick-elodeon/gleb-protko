import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { analyzeContactsCsv, importContacts } from "@/lib/crm/import";

const MAX_BYTES = 3 * 1024 * 1024;

/**
 * Import contacts from CSV (owner only). multipart/form-data: `file`, `business` (polar|homestory), `importConsent` ("1"),
 * `mode` = "preview" (nothing is written, 10 sample rows and a report) | "commit".
 */
export const POST = route(async (req: Request) => {
  await requireSession("owner");
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, "Файл не получен. Выберите CSV-файл и повторите."); }
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new HttpError(400, "Выберите CSV-файл (в Excel: «Сохранить как → CSV UTF-8»).");
  if (file.size > MAX_BYTES) throw new HttpError(413, "Файл больше 3 МБ. Разделите его на части (до 2000 строк в каждой).");
  const business = form.get("business");
  if (business !== "polar" && business !== "homestory") throw new HttpError(400, "Выберите направление: Polar или HomeStory.");
  const commit = form.get("mode") === "commit";
  const a = analyzeContactsCsv(new Uint8Array(await file.arrayBuffer()));
  const report = await importContacts(a, { business, importConsent: form.get("importConsent") === "1" }, !commit);
  return json({
    committed: commit, encoding: a.encoding, delimiter: a.delimiter, total: a.total, mapping: a.mapping, unmapped: a.unmapped,
    created: report.created, updated: report.updated, skipped: report.skipped, tag: report.tag,
    errors: report.errors.slice(0, 50), errorCount: report.errors.length, skippedRows: report.skippedRows.slice(0, 20), errorsCsv: report.errorsCsv,
    sample: a.rows.slice(0, 10).map((r) => ({ line: r.line, name: r.name, phone: r.phone, email: r.email, consent: r.consent })),
  });
});
