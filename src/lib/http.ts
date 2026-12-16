import { NextResponse } from "next/server";
import { ZodError, type ZodType } from "zod";
import { HttpError } from "./auth";
import { withUserLocale } from "@/i18n/server";

/** Russian names of the fields most often seen in validation messages. */
const FIELD: Record<string, string> = {
  name: "Имя", phone: "Телефон", email: "Почта", title: "Название", text: "Текст", value: "Сумма", dueAt: "Срок", business: "Бизнес",
  channel: "Канал", contactId: "Клиент", dealId: "Сделка", orderId: "Заказ", stage: "Этап", language: "Язык", igUsername: "Instagram",
  note: "Заметка", tags: "Теги", address: "Адрес", direction: "Тип записи", scheduledAt: "Время публикации", password: "Пароль", role: "Роль",
  current: "Текущий пароль", at: "Дата и время", source: "Источник", lostReason: "Причина", segment: "Аудитория", draft: "Текст сообщения",
  caption: "Подпись", hashtags: "Хэштеги", frames: "Кадры",
  total: "Сумма заказа", price: "Цена", qty: "Количество", id: "Идентификатор", startsAt: "Начало", amount: "Сумма",
};

export function fieldLabel(path: PropertyKey[]): string {
  const keys = path.filter((p): p is string => typeof p === "string");
  const last = keys[keys.length - 1];
  return last ? FIELD[last] ?? last : "";
}

type Issue = { code: string; path: PropertyKey[]; message: string; minimum?: number | bigint; maximum?: number | bigint; origin?: string; format?: string; expected?: string };

function issueText(i: Issue): string {
  const msg = i.message ?? "";
  if (i.code === "invalid_type") return /undefined|null/.test(msg) ? "обязательное поле" : "неверный формат значения";
  if (i.code === "too_small") {
    if (i.origin === "string") return Number(i.minimum) <= 1 ? "обязательное поле" : `минимум ${i.minimum} символов`;
    if (i.origin === "array") return `выберите хотя бы ${i.minimum}`;
    return `не меньше ${i.minimum}`;
  }
  if (i.code === "too_big") {
    if (i.origin === "string") return `максимум ${i.maximum} символов`;
    if (i.origin === "array") return `не больше ${i.maximum} элементов`;
    return `не больше ${i.maximum}`;
  }
  if (i.code === "invalid_format") {
    if (i.format === "email") return "неверный адрес почты";
    if (i.format === "uuid") return "неверный идентификатор";
    if (i.format === "datetime" || i.format === "date") return "неверная дата или время";
    if (i.format === "url") return "неверная ссылка";
    return "неверный формат";
  }
  if (i.code === "invalid_value") return "выберите значение из списка";
  return msg || "неверное значение";
}

/** «Имя: обязательное поле; Телефон: максимум 30 символов». */
export function describeZod(err: ZodError): string {
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const i of err.issues as Issue[]) {
    const label = fieldLabel(i.path);
    const text = `${label ? `${label}: ` : ""}${issueText(i)}`;
    if (!seen.has(text)) { seen.add(text); parts.push(text); }
    if (parts.length >= 3) break;
  }
  return parts.length ? `Проверьте данные. ${parts.join("; ")}` : "Проверьте введённые данные.";
}

type PgLike = { code?: string; cause?: unknown; message?: string; constraint_name?: string };
function pgError(err: unknown): PgLike | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && e; i++) {
    if (typeof e === "object" && e && typeof (e as PgLike).code === "string" && /^[0-9A-Z]{5}$/.test((e as PgLike).code!)) return e as PgLike;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** Wrap a route handler: consistent JSON errors with readable Russian texts, no stack traces leaked. */
export function route<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await withUserLocale(() => fn(...args));
    } catch (err) {
      if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
      if (err instanceof ZodError) return NextResponse.json({ error: describeZod(err), issues: err.issues }, { status: 400 });
      // Errors thrown by services (NotFound = 404, UserError = 400/409/422).
      const st = (err as { httpStatus?: number } | null)?.httpStatus;
      if (err instanceof Error && typeof st === "number") return NextResponse.json({ error: err.message, ...((err as { extra?: object }).extra ?? {}) }, { status: st });
      // Broken or empty JSON body.
      if (err instanceof SyntaxError) return NextResponse.json({ error: "Запрос не разобран: ожидается JSON. Обновите страницу и повторите." }, { status: 400 });
      const pg = pgError(err);
      if (pg?.code === "22P02") return NextResponse.json({ error: "Неверный идентификатор или формат значения." }, { status: 400 });
      if (pg?.code === "22003") return NextResponse.json({ error: "Слишком большое число." }, { status: 400 });
      if (pg?.code === "23503") return NextResponse.json({ error: "Связанная запись не найдена: клиент, заказ или сделка уже удалены." }, { status: 422 });
      if (pg?.code === "23505") return NextResponse.json({ error: "Такая запись уже существует." }, { status: 409 });
      console.error("[api]", err);
      return NextResponse.json({ error: "Внутренняя ошибка" }, { status: 500 });
    }
  };
}

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status });

/** Read and validate a JSON body: empty or broken JSON gives 400 with a clear text, field errors name the field. */
export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  const raw = await req.text();
  if (!raw.trim()) throw new HttpError(400, "Пустой запрос: нет данных для сохранения.");
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new HttpError(400, "Запрос не разобран: ожидается JSON."); }
  return schema.parse(data);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID_RE.test(v);

/** Path/query id: 400 with a clear text instead of a Postgres 500. */
export function uuidParam(v: string | null | undefined, what = "Идентификатор"): string {
  if (!isUuid(v)) throw new HttpError(400, `Неверная ссылка (${what.toLowerCase()}). Вернитесь на список и откройте запись заново.`);
  return v;
}

/** Hosts that serve this panel besides APP_URL (Caddy serves both; the session cookie is host-only, so each host keeps its own login). */
const EXTRA_PANEL_HOSTS = ["panel.homestory-riga.com"];

/**
 * Absolute URL of a panel path for a redirect. Behind Caddy the standalone Next server sees itself as `localhost:3000`, so
 * `new URL(path, req.url)` sent people to localhost. The public APP_URL wins when it is a real address; otherwise the request's own.
 * Exception: a request that came through another known panel host (`panel.homestory-riga.com`, or hosts in PANEL_HOSTS) stays on
 * that host, because its session cookie exists only there (sending the person to APP_URL would look like a logout).
 */
export function panelUrl(path: string, req: Request): URL {
  const app = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const usable = /^https?:\/\//.test(app) && !/localhost|127\.0\.0\.1|\[::1\]/.test(app);
  const fwdHost = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (usable) {
    const known = [...EXTRA_PANEL_HOSTS, ...(process.env.PANEL_HOSTS ?? "").split(",")].map((h) => h.trim().toLowerCase()).filter(Boolean);
    if (fwdHost && known.includes(fwdHost.toLowerCase()) && new URL(app).host.toLowerCase() !== fwdHost.toLowerCase()) return new URL(path, `https://${fwdHost}/`);
    return new URL(path, app + "/");
  }
  if (fwdHost) return new URL(path, `${req.headers.get("x-forwarded-proto") ?? "https"}://${fwdHost}/`);
  return new URL(path, req.url);
}
