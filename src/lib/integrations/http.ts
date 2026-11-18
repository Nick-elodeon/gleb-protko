/**
 * Shared HTTP layer for external providers (M0-2). Moved here from `content/publish/meta-http.ts` (which re-exports it):
 * Meta Graph today, Meta Marketing API and Google Ads next. Hosts are fixed constants (never user input), so `safeFetch` is
 * not needed; tests inject a fake with `setMetaFetch` / `setIntegrationFetch`. Tokens go in the request as the provider
 * requires; nothing here logs a URL, and every error message is scrubbed (`redact`) before it leaves this module.
 */
import { env } from "@/lib/env";
import { redact } from "./redact";

type FetchLike = typeof fetch;

/** Raised by the Meta HTTP layer: the network answered with an error body. */
export class MetaApiError extends Error {
  /** Response headers of the failed call (BUC usage), when the network answered. */
  headers?: Headers;
  constructor(message: string, public status: number, public code?: number, public subcode?: number, public transient = false) {
    super(message);
    this.name = "MetaApiError";
  }
}
/** The request did not complete (timeout, reset, unreadable body): the outcome of a write is unknown. */
export class MetaNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetaNetworkError";
  }
}

// ------------------------------------------------------------------ Meta Graph (behaviour unchanged from package E)

let metaFetch: FetchLike = (...a) => fetch(...a);
/** Tests (and nothing else) replace the network. */
export function setMetaFetch(f: FetchLike | null) { metaFetch = f ?? ((...a) => fetch(...a)); }

export const THREADS_GRAPH_VERSION = "v1.0";
export const graphBase = (host: "facebook" | "instagram" | "threads") =>
  host === "threads" ? `https://graph.threads.net/${THREADS_GRAPH_VERSION}` : `https://graph.${host}.com/${env().META_GRAPH_VERSION}`;

type Params = Record<string, string | number | boolean | undefined>;
const TIMEOUT_MS = 60_000;

/** One call. Throws `MetaApiError` (the network answered with an error) or `MetaNetworkError` (no usable answer). */
export async function metaCall<T = Record<string, unknown>>(
  base: string, method: "GET" | "POST" | "DELETE", path: string, params: Params, token: string | null,
): Promise<T> {
  return (await metaCallFull<T>(base, method, path, params, token)).data;
}

/** Same call with the response headers (Marketing API reports its load in `X-Business-Use-Case` / `X-Ad-Account-Usage`, M1-2). On an error the headers ride on `MetaApiError.headers`. */
export async function metaCallFull<T = Record<string, unknown>>(
  base: string, method: "GET" | "POST" | "DELETE", path: string, params: Params, token: string | null,
): Promise<{ data: T; headers: Headers }> {
  const url = new URL(`${base}/${path.replace(/^\//, "")}`);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(token ? { ...params, access_token: token } : params)) {
    if (v === undefined) continue;
    if (method === "POST") body.set(k, String(v)); else url.searchParams.set(k, String(v));
  }
  let res: Response;
  try {
    res = await metaFetch(url, method === "POST" ? { method, body, signal: AbortSignal.timeout(TIMEOUT_MS) } : { method, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new MetaNetworkError(redact(e instanceof Error ? e.message : "network error", [token, String(params.client_secret ?? ""), String(params.code ?? "")]));
  }
  type Body = { error?: { message?: string; code?: number; error_subcode?: number; is_transient?: boolean } } & T;
  let data = null as Body | null;
  try { data = (await res.json()) as Body; } catch { data = null; }
  if (!res.ok || (data && data.error)) {
    const e = data ? data.error : undefined;
    const err = new MetaApiError(redact(e?.message ?? `HTTP ${res.status}`, [token, String(params.client_secret ?? ""), String(params.code ?? "")]), res.status, e?.code, e?.error_subcode, Boolean(e?.is_transient) || res.status >= 500);
    err.headers = res.headers;
    throw err;
  }
  if (data === null) throw new MetaNetworkError("Ответ сети нельзя прочитать");
  return { data: data as T, headers: res.headers };
}

/** Poll a processing container until FINISHED. Errors before the irreversible step are safe to retry. */
export async function waitFor(check: () => Promise<{ status: string; detail?: string }>, opts: { timeoutMs?: number; intervalMs?: number } = {}): Promise<void> {
  const timeout = opts.timeoutMs ?? 10 * 60_000;
  const interval = opts.intervalMs ?? 3_000;
  const started = Date.now();
  for (;;) {
    const r = await check();
    if (r.status === "FINISHED" || r.status === "PUBLISHED" || r.status === "READY") return;
    if (r.status === "ERROR" || r.status === "EXPIRED") throw new MetaApiError(`Контейнер: ${r.status}${r.detail ? ` (${r.detail})` : ""}`, 400, undefined, undefined, false);
    if (Date.now() - started > timeout) throw new MetaNetworkError("Контейнер: истекло время обработки");
    await new Promise((res) => setTimeout(res, interval));
  }
}

// ------------------------------------------------------------------ generic JSON call (Google and the next providers)

/** The provider answered with an error status; the message is already scrubbed. */
export class IntegrationHttpError extends Error {
  /** Parsed error body (scrubbed with `redact`): Google puts the machine-readable error code here (`details[].errors[].errorCode`). */
  body?: unknown;
  constructor(message: string, public status: number, public transient: boolean) {
    super(message);
    this.name = "IntegrationHttpError";
  }
}

let integrationFetch: FetchLike = (...a) => fetch(...a);
/** Tests (and nothing else) replace the network. */
export function setIntegrationFetch(f: FetchLike | null) { integrationFetch = f ?? ((...a) => fetch(...a)); }

export type JsonCall = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  /** JSON body (or a ready form body). */
  body?: unknown;
  form?: URLSearchParams;
  /** Exact secrets used by this call (token, client secret): never appear in an error. */
  secrets?: readonly (string | null | undefined)[];
  timeoutMs?: number;
};

/** One JSON request with a timeout; every error (network, status, body) is scrubbed. */
export async function jsonCall<T = Record<string, unknown>>(c: JsonCall): Promise<T> {
  const secrets = c.secrets ?? [];
  const init: RequestInit = {
    method: c.method ?? (c.body !== undefined || c.form ? "POST" : "GET"),
    headers: { accept: "application/json", ...(c.body !== undefined ? { "content-type": "application/json" } : {}), ...(c.headers ?? {}) },
    body: c.form ?? (c.body !== undefined ? JSON.stringify(c.body) : undefined),
    signal: AbortSignal.timeout(c.timeoutMs ?? TIMEOUT_MS),
  };
  let res: Response;
  try {
    res = await integrationFetch(c.url, init);
  } catch (e) {
    throw new IntegrationHttpError(redact(e instanceof Error ? e.message : "network error", secrets), 0, true);
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = JSON.parse(text) as { error?: string | { message?: string }; error_description?: string };
      const m = typeof j.error === "string" ? [j.error, j.error_description].filter(Boolean).join(": ") : j.error?.message;
      if (m) msg = `${msg}: ${m}`;
    } catch { if (text) msg = `${msg}: ${text.slice(0, 300)}`; }
    const err = new IntegrationHttpError(redact(msg, secrets), res.status, res.status === 429 || res.status >= 500);
    try { err.body = JSON.parse(redact(text, secrets)); } catch { /* not JSON */ }
    throw err;
  }
  try { return (text ? JSON.parse(text) : {}) as T; } catch { throw new IntegrationHttpError("Ответ сервиса нельзя прочитать", res.status, false); }
}
