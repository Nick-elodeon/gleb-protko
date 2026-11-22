import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { t } from "@/i18n";
import { MAX_BODY_BYTES } from "@/lib/import/bitrix/protocol";
import { BitrixBody } from "@/lib/import/bitrix/schemas";
import { FieldsFirstError, bitrixSummary, importBitrixBatch } from "@/lib/import/bitrix/importer";
import { mutate, userActor, withTx } from "@/lib/mutate";

/**
 * Перенос из Bitrix24 (только владелец). POST {kind, items}: пачка сырых объектов Bitrix REST, до 5 МБ.
 * Ответ: {kind, saved, skipped, failed, errors: [{id, code, detail?}]}. 409 `fields_first` — сначала пришлите описания полей этого типа.
 * GET — сводка: сколько записей каждого вида в архиве, сделки по воронкам.
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("owner");
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, t("orders.bitrix.api.tooBig"));
  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) throw new HttpError(413, t("orders.bitrix.api.tooBig"));
  if (!raw.trim()) throw new HttpError(400, t("orders.bitrix.api.empty"));
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new HttpError(400, t("orders.bitrix.api.badJson")); }
  const b = BitrixBody.parse(data);
  try {
    const r = await importBitrixBatch(b.kind, b.items);
    // аудит пачки: кто и сколько перенёс (без события: на импорт ничего не срабатывает)
    await withTx((tx) => mutate(tx, { entityType: "import", entityId: "bitrix", actor: userActor(s.userId), action: "create",
      changes: { [b.kind]: [null, { received: b.items.length, saved: r.saved, skipped: r.skipped, failed: r.failed }] } }));
    return json({ kind: b.kind, ...r });
  } catch (e) {
    if (e instanceof FieldsFirstError) return json({ error: t("orders.bitrix.api.fieldsFirst"), code: "fields_first", entity: e.entity }, 409);
    throw e;
  }
});

export const GET = route(async () => {
  await requireSession("owner");
  return json(await bitrixSummary());
});
