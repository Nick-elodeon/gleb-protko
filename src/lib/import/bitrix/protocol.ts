/**
 * Протокол переноса из Bitrix24 (без ключа и вебхука). Сборщик запускает интегратор в браузере владельца на странице Bitrix
 * (`BX.rest.callMethod`, сессия владельца) и шлёт пачки в окно панели через `window.postMessage`:
 *
 *   Bitrix → панель   {type: "gp-bitrix", kind, batch: number, total?: number, items: [...]}
 *   Bitrix → панель   {type: "gp-bitrix-done"}
 *   панель → Bitrix   {type: "gp-bitrix-ack", kind, batch, ok, error?, saved?, failed?}   (после сохранения пачки на сервере)
 *
 * Панель принимает сообщения ТОЛЬКО от `BITRIX_ORIGIN` (строгое равенство). Модуль без серверных импортов: его читает страница.
 */

export const BITRIX_ORIGIN = "https://homestory.bitrix24.ru";
export const BITRIX_DEALS_URL = `${BITRIX_ORIGIN}/crm/deal/`;
export const BITRIX_WINDOW = "bitrix";
export const BITRIX_SYSTEM = "bitrix";

/** Виды данных в порядке отправки: справочники и поля раньше записей (сервер отклоняет записи без полей их типа). */
export const BITRIX_KINDS = [
  "users", "statuses", "categories", "fields", "productSections", "products", "companies", "requisites", "bankDetails",
  "contacts", "leads", "deals", "productRows", "activities", "timelineComments", "smartItems",
] as const;
export type BitrixKind = (typeof BITRIX_KINDS)[number];
export const isBitrixKind = (k: unknown): k is BitrixKind => typeof k === "string" && (BITRIX_KINDS as readonly string[]).includes(k);

/** Записи, которым нужны описания полей своего типа (иначе неизвестно, какое поле чувствительное). */
export const NEEDS_FIELDS: Partial<Record<BitrixKind, "deal" | "lead" | "contact" | "company">> = {
  deals: "deal", leads: "lead", contacts: "contact", companies: "company",
};

/** Строгая проверка источника сообщения: только портал HomeStory, без поддоменов, портов и «похожих» адресов. */
export function isBitrixOrigin(origin: unknown): boolean {
  return origin === BITRIX_ORIGIN;
}

export type BitrixBatchMessage = { type: "gp-bitrix"; kind: BitrixKind; batch: number; total?: number; items: unknown[] };
export type BitrixDoneMessage = { type: "gp-bitrix-done" };
export type BitrixMessage = BitrixBatchMessage | BitrixDoneMessage;
export type BitrixAck = { type: "gp-bitrix-ack"; kind: BitrixKind | string; batch: number; ok: boolean; error?: string; saved?: number; failed?: number };

/** Разбор `event.data`: null — не наше сообщение или неверная форма (такое молча игнорируется). */
export function parseBitrixMessage(data: unknown): BitrixMessage | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.type === "gp-bitrix-done") return { type: "gp-bitrix-done" };
  if (d.type !== "gp-bitrix") return null;
  if (!isBitrixKind(d.kind)) return null;
  if (typeof d.batch !== "number" || !Number.isInteger(d.batch) || d.batch < 0) return null;
  if (!Array.isArray(d.items)) return null;
  if (d.total !== undefined && (typeof d.total !== "number" || !Number.isFinite(d.total) || d.total < 0)) return null;
  return { type: "gp-bitrix", kind: d.kind, batch: d.batch, ...(typeof d.total === "number" ? { total: d.total } : {}), items: d.items };
}

export function ackOf(kind: BitrixKind | string, batch: number, r: { ok: boolean; error?: string; saved?: number; failed?: number }): BitrixAck {
  return { type: "gp-bitrix-ack", kind, batch, ok: r.ok, ...(r.error ? { error: r.error } : {}), ...(r.saved !== undefined ? { saved: r.saved } : {}), ...(r.failed !== undefined ? { failed: r.failed } : {}) };
}

/** Тело POST /api/import/bitrix не больше 5 МБ: большую пачку страница режет на части сама. */
export const MAX_BODY_BYTES = 5 * 1024 * 1024;
/** Порог, по которому страница режет пачку перед отправкой (запас под обёртку JSON). */
export const CHUNK_BYTES = 4 * 1024 * 1024;
export const MAX_ITEMS = 2000;

/** Разрезать пачку на части, каждая не больше `limit` байт в JSON (одна запись больше лимита идёт одна — сервер её отклонит). */
export function chunkItems(items: unknown[], limit = CHUNK_BYTES): unknown[][] {
  const out: unknown[][] = [];
  let cur: unknown[] = [];
  let size = 2;
  for (const it of items) {
    const n = new TextEncoder().encode(JSON.stringify(it)).length + 1;
    if (cur.length && (size + n > limit || cur.length >= MAX_ITEMS)) { out.push(cur); cur = []; size = 2; }
    cur.push(it); size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}
