import { HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { canSeeCost, estimatesSession } from "@/lib/estimates/service";
import { ApplyBody, IMPORT_MAX_FILES, UndoBody, applyImport, readPriceFiles, undoImport } from "@/lib/estimates/price-import";
import { LIMIT_FILE, MB } from "@/lib/files/validate";
import { t } from "@/i18n";
import { z } from "zod";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * «Загрузить прайс (PDF / фото)»: multipart `file` × 1..8 (PDF, JPG, PNG, WEBP, HEIC; ≤ 25 MB each). The files are stored private, read, and the
 * lines found come back for the review window — NOTHING is written to the price here. Same right as the rest of the catalog API (owner / manager).
 */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  if (Number(req.headers.get("content-length") ?? 0) > (LIMIT_FILE + MB) * IMPORT_MAX_FILES) throw new HttpError(413, t("estprice.err.tooBigAll"));
  let form: FormData;
  try { form = await req.formData(); } catch { throw new HttpError(400, t("estprice.err.noFile")); }
  const files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) throw new HttpError(400, t("estprice.err.noFile"));
  if (files.length > IMPORT_MAX_FILES) throw new HttpError(422, t("estprice.err.tooMany", { n: IMPORT_MAX_FILES }));
  const big = files.find((f) => f.size > LIMIT_FILE);
  if (big) throw new HttpError(413, t("estprice.err.tooBig", { name: big.name }));
  const r = await readPriceFiles(await Promise.all(files.map(async (f) => ({ buf: Buffer.from(await f.arrayBuffer()), name: f.name, mime: f.type }))), s.userId);
  return json({ ...r, canCost: canSeeCost(s) });
});

const Body = z.discriminatedUnion("op", [ApplyBody, UndoBody]);

/** «Добавить N строк» (only the ticked lines; nothing is deleted, no duplicates) and «Отменить» (rows nobody edited since). */
export const PUT = route(async (req: Request) => {
  const s = await estimatesSession(true);
  const b = await parseBody(req, Body);
  const cost = canSeeCost(s);
  return json(b.op === "apply" ? await applyImport(b.rows, cost) : await undoImport(b, cost));
});
