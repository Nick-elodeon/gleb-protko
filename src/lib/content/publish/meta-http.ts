/**
 * Meta Graph HTTP layer of package E. Hosts are fixed constants (never user input), so `safeFetch` is not needed here; tests
 * inject a fake with `setMetaFetch`. Tokens go in the request (query for GET, body for POST) as Meta requires; nothing here
 * logs a URL, and every error message is scrubbed (`redact`) before it leaves this module.
 */
import { env } from "@/lib/env";
import { MetaApiError, MetaNetworkError } from "./types";
import { redact } from "./redact";

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...a) => fetch(...a);
/** Tests (and nothing else) replace the network. */
export function setMetaFetch(f: FetchLike | null) { fetchImpl = f ?? ((...a) => fetch(...a)); }

export const THREADS_GRAPH_VERSION = "v1.0";
export const graphBase = (host: "facebook" | "instagram" | "threads") =>
  host === "threads" ? `https://graph.threads.net/${THREADS_GRAPH_VERSION}` : `https://graph.${host}.com/${env().META_GRAPH_VERSION}`;

type Params = Record<string, string | number | boolean | undefined>;
const TIMEOUT_MS = 60_000;

/** One call. Throws `MetaApiError` (the network answered with an error) or `MetaNetworkError` (no usable answer). */
export async function metaCall<T = Record<string, unknown>>(
  base: string, method: "GET" | "POST" | "DELETE", path: string, params: Params, token: string | null,
): Promise<T> {
  const url = new URL(`${base}/${path.replace(/^\//, "")}`);
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(token ? { ...params, access_token: token } : params)) {
    if (v === undefined) continue;
    if (method === "POST") body.set(k, String(v)); else url.searchParams.set(k, String(v));
  }
  let res: Response;
  try {
    res = await fetchImpl(url, method === "POST" ? { method, body, signal: AbortSignal.timeout(TIMEOUT_MS) } : { method, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new MetaNetworkError(redact(e instanceof Error ? e.message : "network error", [token, String(params.client_secret ?? ""), String(params.code ?? "")]));
  }
  type Body = { error?: { message?: string; code?: number; error_subcode?: number; is_transient?: boolean } } & T;
  let data = null as Body | null;
  try { data = (await res.json()) as Body; } catch { data = null; }
  if (!res.ok || (data && data.error)) {
    const e = data ? data.error : undefined;
    throw new MetaApiError(redact(e?.message ?? `HTTP ${res.status}`, [token, String(params.client_secret ?? ""), String(params.code ?? "")]), res.status, e?.code, e?.error_subcode, Boolean(e?.is_transient) || res.status >= 500);
  }
  if (data === null) throw new MetaNetworkError("Ответ сети нельзя прочитать");
  return data as T;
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
