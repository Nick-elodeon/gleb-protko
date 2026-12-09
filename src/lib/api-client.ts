/**
 * Клиентская обёртка над fetch для всех форм панели.
 * Любая ошибка превращается в ApiError с конкретным русским текстом: нет сети, сессия истекла,
 * нет прав, неверные данные (текст сервера), сбой сервера. Ни одного «Не получилось» без причины.
 */
import { t } from "@/i18n";

export type ApiErrorKind = "network" | "auth" | "forbidden" | "not_found" | "validation" | "conflict" | "server" | "unknown";

export class ApiError extends Error {
  readonly status: number;
  readonly kind: ApiErrorKind;
  readonly issues?: { path?: (string | number)[]; message: string }[];
  /** Machine code of the server (`health_blocked`…) when the body carried one. */
  readonly code?: string;
  constructor(message: string, status: number, kind: ApiErrorKind, issues?: ApiError["issues"], code?: string) {
    super(message);
    this.code = code;
    this.name = "ApiError";
    this.status = status;
    this.kind = kind;
    this.issues = issues;
  }
}

export const OFFLINE_TEXT = "Нет сети, не сохранено. Проверьте соединение и повторите.";

function fieldLabel(path?: (string | number)[]) {
  const last = path?.filter((p) => typeof p === "string").pop();
  return last ? String(last) : "";
}

function describe(status: number, body: unknown): ApiError {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; issues?: ApiError["issues"]; code?: unknown };
  const code = typeof b.code === "string" ? b.code : undefined;
  const server = typeof b.error === "string" && b.error.trim() ? b.error.trim() : "";
  if (status === 401) return new ApiError(server && server !== "Нужно войти" ? server : "Сессия истекла. Войдите снова — введённое не потеряется, пока вы не закроете страницу.", 401, "auth");
  if (status === 403) return new ApiError(server || "Недостаточно прав для этого действия. Обратитесь к владельцу.", 403, "forbidden", undefined, code);
  if (status === 404) return new ApiError(server || "Запись не найдена: возможно, её уже удалили. Обновите страницу.", 404, "not_found");
  if (status === 409) return new ApiError(server || "Конфликт: запись уже изменена. Обновите страницу и повторите.", 409, "conflict", undefined, code);
  if (status === 400 || status === 422) {
    const first = b.issues?.[0];
    const f = first ? fieldLabel(first.path) : "";
    const msg = first && /^(invalid|expected|too |required)/i.test(first.message) ? "заполнено неверно или пропущено" : first?.message ?? "";
    const detail = first ? `${f ? `поле «${f}» ` : ""}${msg}`.trim() : "";
    const text = server && server !== "Неверные данные" ? server : detail ? `Проверьте данные: ${detail}` : "Проверьте введённые данные.";
    return new ApiError(text, status, "validation", b.issues);
  }
  if (status === 413) return new ApiError(server || "Файл или текст слишком большой.", status, "validation");
  if (status === 429) return new ApiError(server || "Слишком много попыток. Подождите минуту и повторите.", status, "server");
  if (status >= 500) return new ApiError(server && server !== "Внутренняя ошибка" ? server : `Сбой на сервере (код ${status}). Введённое сохранено на странице — повторите через минуту.`, status, "server");
  return new ApiError(server || `Неожиданный ответ сервера (код ${status}).`, status, "unknown");
}

export type ApiOptions = Omit<RequestInit, "body"> & { body?: unknown; json?: boolean };

/** `api<T>(url, { method: "POST", body })` — JSON туда и обратно; бросает ApiError. */
export async function api<T = unknown>(url: string, opts: ApiOptions = {}): Promise<T> {
  const { body, headers, json = true, ...rest } = opts;
  const isForm = typeof FormData !== "undefined" && body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(url, {
      credentials: "same-origin",
      ...rest,
      headers: { ...(body !== undefined && !isForm ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
  } catch (e) {
    if ((e as { name?: string })?.name === "AbortError") throw e;
    throw new ApiError(OFFLINE_TEXT, 0, "network");
  }
  const text = await res.text().catch(() => "");
  let data: unknown = null;
  if (text) { try { data = JSON.parse(text); } catch { data = text; } }
  if (!res.ok) throw describe(res.status, data);
  return (json ? data : text) as T;
}

/** Our own messages are written for people (in Russian or Latvian); a browser's own one («Failed to fetch», a WebCodecs error) is English. */
const HUMAN = /[\u0400-\u04FFĀ-žā]/u;
const NETWORKISH = /fetch|network|load failed|connection|timed? ?out|offline/i;

/**
 * Текст для показа пользователю из любого пойманного исключения. A raw browser/library error (English, a class name)
 * never reaches the screen: the person gets «what happened and what to press», the original goes to the console.
 */
export function errorMessage(e: unknown, fallback?: string): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error && e.message && HUMAN.test(e.message)) return e.message;
  if (e instanceof Error && e.name === "AbortError") return t("content.wp4.err.aborted");
  if (e !== undefined && e !== null) { try { console.warn("[errorMessage]", e); } catch { /* no console */ } }
  // the caller's own text («Экспорт не удался») says more than the generic one
  if (fallback) return fallback;
  if (e instanceof Error && NETWORKISH.test(e.message)) return t("content.wp4.err.network");
  return t("content.wp4.err.unknown");
}
