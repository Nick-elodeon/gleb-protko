/**
 * Thin Search Console API client (webmasters v3): `sites.list` and `searchAnalytics.query`, read only, with the panel's service account
 * (scope webmasters.readonly). Port of Social Assist `gsc-client.ts` on GP's HTTP layer (`jsonCall`: timeouts, scrubbed errors,
 * `setIntegrationFetch` in tests). Quota / 5xx answers are retried with backoff; an expired cached token is refreshed once.
 * Errors carry a code only (never the request, the token or the response body).
 */
import { IntegrationHttpError, jsonCall } from "@/lib/integrations/http";
import { GoogleSaError, GSC_SCOPE, saToken } from "./google-sa";
import type { ApiRow } from "./gsc-plan";

export type GscErrorCode = "NOT_CONFIGURED" | "KEY_INVALID" | "AUTH_FAILED" | "NO_ACCESS" | "SITE_NOT_FOUND" | "API_DISABLED" | "QUOTA" | "UNAVAILABLE" | "BAD_REQUEST";
export class GscError extends Error { constructor(public code: GscErrorCode) { super(code); this.name = "GscError"; } }

export const GSC_ERROR_TEXT: Record<GscErrorCode, string> = {
  NOT_CONFIGURED: "Сервисный аккаунт Google не подключён (нет файла ключа на сервере).",
  KEY_INVALID: "Файл ключа сервисного аккаунта не читается или не подходит.",
  AUTH_FAILED: "Google не принял ключ сервисного аккаунта: создайте новый ключ.",
  NO_ACCESS: "У сервисного аккаунта нет доступа к этому сайту в Search Console: добавьте его адрес как пользователя «Ограниченный».",
  SITE_NOT_FOUND: "Такого ресурса в Search Console нет: проверьте адрес сайта.",
  API_DISABLED: "В Google Cloud не включён «Google Search Console API».",
  QUOTA: "Лимит запросов Search Console на сейчас исчерпан. Повторим позже.",
  UNAVAILABLE: "Search Console сейчас не отвечает. Повторим позже.",
  BAD_REQUEST: "Search Console не принял запрос.",
};

export type GscSiteEntry = { siteUrl: string; permissionLevel: string };
export type GscQuery = { startDate: string; endDate: string; dimensions: ("date" | "query" | "page" | "country" | "device")[]; rowLimit: number; startRow: number; type?: "web"; dataState?: "final" | "all" };
export type GscDeps = { sleep?: (ms: number) => Promise<void>; token?: (fresh: boolean) => Promise<string> };

const API = "https://www.googleapis.com/webmasters/v3";
const RETRY_MS = [1_000, 4_000, 12_000];
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function fromSa(e: unknown): never {
  if (e instanceof GoogleSaError) throw new GscError(e.code === "NOT_CONFIGURED" ? "NOT_CONFIGURED" : e.code === "KEY_INVALID" || e.code === "KEY_UNREADABLE" ? "KEY_INVALID" : e.code === "TOKEN_REJECTED" ? "AUTH_FAILED" : "UNAVAILABLE");
  throw e;
}

async function call<T>(path: string, init: { method: "GET" | "POST"; body?: unknown }, deps: GscDeps): Promise<T> {
  const sleep = deps.sleep ?? defaultSleep;
  const getToken = deps.token ?? ((fresh: boolean) => saToken(GSC_SCOPE, { fresh }));
  let refreshed = false;
  for (let attempt = 0; ; attempt++) {
    let token: string;
    try { token = await getToken(refreshed); } catch (e) { fromSa(e); }
    try {
      return await jsonCall<T>({ method: init.method, url: `${API}${path}`, headers: { authorization: `Bearer ${token}` }, body: init.body, secrets: [token], timeoutMs: 60_000 });
    } catch (e) {
      if (!(e instanceof IntegrationHttpError)) throw new GscError("UNAVAILABLE");
      const b = e.body as { error?: { errors?: { reason?: string }[]; status?: string; message?: string } } | undefined;
      const reason = b?.error?.errors?.[0]?.reason ?? "";
      const quota = e.status === 429 || /rateLimitExceeded|quotaExceeded|userRateLimitExceeded/.test(reason);
      if (e.status === 401 && !refreshed) { refreshed = true; continue; }
      if (e.status === 0 || quota || e.status >= 500) {
        if (attempt < RETRY_MS.length) { await sleep(RETRY_MS[attempt]); continue; }
        throw new GscError(quota ? "QUOTA" : "UNAVAILABLE");
      }
      if (e.status === 401) throw new GscError("AUTH_FAILED");
      if (e.status === 403) throw new GscError(/accessNotConfigured|SERVICE_DISABLED/.test(`${reason} ${b?.error?.status ?? ""} ${b?.error?.message ?? ""}`) ? "API_DISABLED" : "NO_ACCESS");
      if (e.status === 404) throw new GscError("SITE_NOT_FOUND");
      throw new GscError("BAD_REQUEST");
    }
  }
}

/** Properties the service account can see. */
export async function listGscSites(deps: GscDeps = {}): Promise<GscSiteEntry[]> {
  const r = await call<{ siteEntry?: { siteUrl?: unknown; permissionLevel?: unknown }[] }>("/sites", { method: "GET" }, deps);
  return (r.siteEntry ?? []).filter((x): x is GscSiteEntry => typeof x.siteUrl === "string" && typeof x.permissionLevel === "string" && x.permissionLevel !== "siteUnverifiedUser")
    .map((x) => ({ siteUrl: x.siteUrl, permissionLevel: x.permissionLevel }));
}

/** One page of searchAnalytics.query (up to 25,000 rows). */
export async function queryGsc(property: string, q: GscQuery, deps: GscDeps = {}): Promise<ApiRow[]> {
  const r = await call<{ rows?: ApiRow[] }>(`/sites/${encodeURIComponent(property)}/searchAnalytics/query`, { method: "POST", body: { type: "web", dataState: "final", ...q } }, deps);
  return (r.rows ?? []).filter((x) => Array.isArray(x.keys) && Number.isFinite(x.impressions));
}
