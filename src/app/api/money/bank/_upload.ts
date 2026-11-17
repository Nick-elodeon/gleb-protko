import { z } from "zod";
import { HttpError } from "@/lib/auth";
import { MAX_FILE_BYTES } from "@/lib/bank/types";
import type { CsvMapping } from "@/lib/db/schema";

const col = z.string().trim().max(120);
export const MappingSchema = z.object({
  delimiter: z.string().max(1).optional(),
  date: col.min(1, "Укажите колонку с датой"), valueDate: col.optional(), amount: col.optional(), credit: col.optional(), debit: col.optional(), direction: col.optional(), currency: col.optional(),
  counterparty: col.optional(), counterpartyIban: col.optional(), purpose: z.array(col).max(4).optional(), reference: col.optional(), bankRef: col.optional(), accountIban: col.optional(),
  dateFormat: z.enum(["auto", "dmy", "ymd", "mdy"]).optional(), decimal: z.enum(["auto", ",", "."]).optional(),
  onlyRows: z.object({ column: col, values: z.array(col).max(20) }).optional(),
}).strict();

/** A statement upload: multipart `file` (≤ 5 МБ, refused before it is buffered when the header says so) + optional text fields. */
export async function readUpload(req: Request): Promise<{ buf: Buffer; name: string; fields: Record<string, string> }> {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_FILE_BYTES + 512 * 1024) throw new HttpError(413, "Файл больше 5 МБ. Скачайте выписку за более короткий период.");
  const form = await req.formData().catch(() => { throw new HttpError(400, "Файл не получен: выберите выписку и повторите."); });
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new HttpError(400, "Файл не получен или пустой: выберите выписку и повторите.");
  if (file.size > MAX_FILE_BYTES) throw new HttpError(413, "Файл больше 5 МБ. Скачайте выписку за более короткий период.");
  const fields: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") fields[k] = v.slice(0, 5000);
  return { buf: Buffer.from(await file.arrayBuffer()), name: file.name || "statement", fields };
}

export function readMapping(raw: string | undefined): CsvMapping | undefined {
  if (!raw) return undefined;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new HttpError(400, "Сопоставление колонок передано неверно."); }
  return MappingSchema.parse(data) as CsvMapping;
}

export const bizOf = (v: string | undefined): "polar" | "homestory" | null => (v === "polar" || v === "homestory" ? v : null);
