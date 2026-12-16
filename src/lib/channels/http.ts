/**
 * One fetch for every provider call of the channels (WhatsApp Meta / 360dialog, Messenger, Instagram, Telegram files, media URLs):
 * replaced in tests (`setChannelsFetch`), never a real call there. Provider errors are thrown as `ProviderError` with the provider
 * code; the text never carries the token (it is cut out with `redact`).
 */
import { redact } from "../integrations/redact";

type FetchLike = typeof fetch;
let impl: FetchLike = (...a) => fetch(...a);
export function setChannelsFetch(f: FetchLike | null) { impl = f ?? ((...a) => fetch(...a)); }
export const channelsFetch: FetchLike = (...a) => impl(...a);

export class ProviderError extends Error {
  constructor(message: string, public status = 0, public code: number | null = null, public windowClosed = false) { super(message); this.name = "ProviderError"; }
}

/** JSON call; a non-2xx answer or `{ error }` becomes a ProviderError (131047 WA / 10 IG / 2018278 Messenger: the 24h window). */
export async function callJson<T = Record<string, unknown>>(url: string, init: RequestInit & { secrets?: string[]; timeoutMs?: number } = {}): Promise<T> {
  const { secrets = [], timeoutMs = 20_000, ...rest } = init;
  let res: Response;
  try {
    res = await impl(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new ProviderError(redact((e as Error).message || "network", secrets), 0);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string; code?: number; error_subcode?: number } | string; errors?: { title?: string; code?: number }[]; meta?: { developer_message?: string } };
  const err = typeof data.error === "object" ? data.error : data.error ? { message: String(data.error) } : data.errors?.[0] ? { message: data.errors[0].title, code: data.errors[0].code } : null;
  if (!res.ok || err) {
    const code = err && "code" in err && typeof err.code === "number" ? err.code : null;
    const msg = redact(String(err?.message ?? data.meta?.developer_message ?? `HTTP ${res.status}`), secrets).slice(0, 300);
    throw new ProviderError(msg, res.status, code, code === 131047 || code === 10 || code === 2018278 || code === 551);
  }
  return data as T;
}
