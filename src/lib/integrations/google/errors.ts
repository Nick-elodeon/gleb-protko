/**
 * Google Ads errors in plain Russian (M2-1, MARKETING-PLAN 4.2, `03` §1.1). The REST API puts the machine-readable code in
 * `error.details[].errors[].errorCode.<group> = "CODE"`; `codeOf` finds it, `explain` turns it into a sentence the owner can act on.
 * Nothing here ever contains a token: the HTTP layer scrubs every message (`redact`).
 */
import { IntegrationHttpError } from "../http";

export class GoogleAdsError extends Error {
  constructor(message: string, public code: string | null, public status: number, public transient = false, public retryAfterSec?: number) {
    super(message);
    this.name = "GoogleAdsError";
  }
}
/** The daily operation budget is spent (or the safe share of it): the run stops, no retry until tomorrow. */
export class GoogleQuotaStop extends Error {
  constructor(public used: number, public limit: number) {
    super(`Лимит запросов Google Ads на сегодня почти исчерпан (${used} из ${limit}): синк продолжится завтра.`);
    this.name = "GoogleQuotaStop";
  }
}

type Body = { error?: { code?: number; status?: string; message?: string; details?: { errors?: { errorCode?: Record<string, string>; message?: string }[] }[] } };

/** First error code of the failure («CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION»); falls back to the gRPC status («PERMISSION_DENIED»). */
export function codeOf(body: unknown): string | null {
  const b = (Array.isArray(body) ? body[0] : body) as Body | null | undefined;
  for (const d of b?.error?.details ?? []) for (const e of d.errors ?? []) {
    const v = Object.values(e.errorCode ?? {})[0];
    if (typeof v === "string" && v) return v;
  }
  return b?.error?.status ?? null;
}

export const AUTH_CODES = new Set(["AUTHENTICATION_ERROR", "OAUTH_TOKEN_EXPIRED", "OAUTH_TOKEN_INVALID", "OAUTH_TOKEN_REVOKED", "OAUTH_TOKEN_HEADER_INVALID", "UNAUTHENTICATED", "invalid_grant", "invalid_client", "unauthorized_client"]);
export const QUOTA_CODES = new Set(["RESOURCE_EXHAUSTED", "RESOURCE_TEMPORARILY_EXHAUSTED", "QUOTA_ERROR", "RATE_EXCEEDED"]);
/** Codes of the spent DAILY operation quota (not a short burst): no retry, the run stops until the next quota day. */
export const DAILY_QUOTA_CODES = new Set(["RESOURCE_EXHAUSTED"]);

const TEXT: Record<string, string> = {
  CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION: "Cloud-проект пока на уровне доступа Test: боевые аккаунты Google Ads ему недоступны. В консоли Google Cloud → «Google Ads API Overview» подайте заявку на уровень Explorer (обычно одобряют автоматически), потом нажмите «Проверить».",
  ACTION_NOT_PERMITTED: "Google отказал: у Cloud-проекта нет доступа к боевым аккаунтам (уровень Test). Подайте заявку на уровень Explorer в «Google Ads API Overview».",
  USER_PERMISSION_DENIED: "У подключения нет доступа к этому аккаунту Google Ads. Добавьте e-mail сервисного аккаунта в «Администрирование → Доступ и безопасность» аккаунта с ролью «Только чтение». Если аккаунт под управляющим (MCC), укажите его ID в поле «Управляющий аккаунт».",
  CUSTOMER_NOT_FOUND: "Такого аккаунта Google Ads не нашли: проверьте Customer ID (10 цифр).",
  CUSTOMER_NOT_ENABLED: "Аккаунт Google Ads не активен (не завершена настройка или закрыт).",
  DEVELOPER_TOKEN_NOT_APPROVED: "Токен разработчика не одобрен для боевых аккаунтов. С 09.09.2026 уровень доступа привязан к Cloud-проекту: подайте заявку Explorer, токен не нужен.",
  DEVELOPER_TOKEN_PROHIBITED: "Google не принимает этот токен разработчика. Оставьте поле пустым: он больше не нужен.",
  DEVELOPER_TOKEN_INVALID: "Токен разработчика указан неверно. Поле можно оставить пустым.",
  SERVICE_DISABLED: "В Cloud-проекте не включён Google Ads API. APIs & Services → Library → «Google Ads API» → Enable.",
  ACCESS_NOT_CONFIGURED: "В Cloud-проекте не включён Google Ads API. APIs & Services → Library → «Google Ads API» → Enable.",
  PERMISSION_DENIED: "Google отказал в доступе. Проверьте: API включён в Cloud-проекте, сервисный аккаунт добавлен в аккаунт Google Ads, указан верный управляющий аккаунт.",
  OAUTH_TOKEN_REVOKED: "Доступ отозван в аккаунте Google. Подключите заново.",
  invalid_grant: "Google не принимает ключ или токен: он отозван, истёк или часы сервера сбились. Для входа через пользователя: если экран согласия в статусе Testing, токен живёт 7 дней, переведите его в Production.",
  invalid_client: "Google не узнаёт OAuth-клиент: проверьте client_id и client_secret.",
  RESOURCE_EXHAUSTED: "Лимит запросов Google Ads исчерпан. Синк подождёт до следующих суток.",
  RESOURCE_TEMPORARILY_EXHAUSTED: "Google просит притормозить. Синк повторит запрос позже.",
  QUERY_ERROR: "Google не принял запрос к данным (ошибка в запросе или поле недоступно для этого аккаунта).",
  REQUEST_ERROR: "Google не принял запрос.",
  INTERNAL_ERROR: "У Google временный сбой. Повторим.",
};

export function explain(code: string | null, status = 0, fallback = ""): string {
  if (code && TEXT[code]) return TEXT[code];
  if (status === 401) return "Google не принимает доступ: ключ недействителен или отозван. Подключите заново.";
  if (status === 403) return TEXT.PERMISSION_DENIED;
  if (status === 429) return TEXT.RESOURCE_TEMPORARILY_EXHAUSTED;
  if (status >= 500) return TEXT.INTERNAL_ERROR;
  return fallback ? `Google Ads: ${fallback}`.slice(0, 300) : "Google Ads вернул ошибку.";
}

/** An `IntegrationHttpError` (already scrubbed) → `GoogleAdsError` with the code and the owner's sentence. */
export function fromHttp(e: unknown): GoogleAdsError {
  if (e instanceof GoogleAdsError) return e;
  if (e instanceof IntegrationHttpError) {
    const code = codeOf(e.body);
    const quota = (code && QUOTA_CODES.has(code)) || e.status === 429;
    const err = new GoogleAdsError(explain(code, e.status, e.message.replace(/^HTTP \d+:?\s*/, "")), code, e.status, quota || e.transient);
    return err;
  }
  return new GoogleAdsError(e instanceof Error ? e.message.slice(0, 200) : "Сеть недоступна", null, 0, true);
}

export const isAuthFailure = (e: unknown): boolean => e instanceof GoogleAdsError && (e.status === 401 || (!!e.code && AUTH_CODES.has(e.code)));
export const isProductionAccessError = (e: unknown): boolean => e instanceof GoogleAdsError && (e.code === "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" || e.code === "ACTION_NOT_PERMITTED");
export const isQuota = (e: unknown): boolean => e instanceof GoogleAdsError && ((!!e.code && QUOTA_CODES.has(e.code)) || e.status === 429);
