/**
 * Altegio API v1 client (https://developer.alteg.io/en/b2b-v1/openapi): `Authorization: Bearer <partner>, User <user>`,
 * `Accept: application/vnd.api.v2+json`.
 *
 * The limit of Altegio is 200 requests a minute (5 a second): every request of this process waits in ONE queue (`limiter`) that keeps
 * both windows. 429 and 5xx (and a network error) are retried with a pause (`Retry-After` when Altegio sends it); after the last try the
 * error goes up and the import stops on its cursor (it continues from there on the next start).
 *
 * Secrets never reach an error text: `AltegioError` carries a code and the HTTP status only.
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

export type AltegioAuth = { partnerToken: string; userToken?: string | null; companyId: string; baseUrl: string };
export type AltegioEnvelope<T> = { success?: boolean; data?: T; meta?: Record<string, unknown> | unknown[] };

export type AltegioErrorCode = "auth" | "forbidden" | "not_found" | "rate" | "server" | "network" | "bad";
export class AltegioError extends Error {
  constructor(public code: AltegioErrorCode, public status: number, public path: string) {
    super(`altegio ${code} ${status} ${path}`);
    this.name = "AltegioError";
  }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, i);
let clock = { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };
/** Tests: a fake Altegio. */
export function setAltegioFetch(f: FetchLike | null) { fetchImpl = f ?? ((u, i) => fetch(u, i)); }
/** Tests: a fake clock (the limiter waits on it). */
export function setAltegioClock(c: { now: () => number; sleep: (ms: number) => Promise<void> } | null) {
  clock = c ?? { now: () => Date.now(), sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)) };
}

export const LIMIT_PER_SECOND = 5;
export const LIMIT_PER_MINUTE = 200;

/** Sliding windows of 1 s and 60 s. `take()` resolves when one more request fits in both. */
export class RateLimiter {
  private stamps: number[] = [];
  constructor(private perSecond = LIMIT_PER_SECOND, private perMinute = LIMIT_PER_MINUTE) {}
  reset() { this.stamps = []; }
  async take(): Promise<void> {
    for (;;) {
      const t = clock.now();
      while (this.stamps.length && this.stamps[0] <= t - 60_000) this.stamps.shift();
      const inSecond = this.stamps.filter((x) => x > t - 1000);
      if (this.stamps.length < this.perMinute && inSecond.length < this.perSecond) { this.stamps.push(t); return; }
      const waitMinute = this.stamps.length >= this.perMinute ? this.stamps[this.stamps.length - this.perMinute] + 60_000 - t : 0;
      const waitSecond = inSecond.length >= this.perSecond ? inSecond[inSecond.length - this.perSecond] + 1000 - t : 0;
      await clock.sleep(Math.max(waitMinute, waitSecond, 1));
    }
  }
}
/** One queue for the whole process: the 30-minute sync, the webhook insurance and the import share the limit. */
export const limiter = new RateLimiter();

export const MAX_TRIES = 5;
let requestCounter = 0;
/** Requests sent since the process started (the import shows the difference). */
export const requestsSent = () => requestCounter;

export function authHeader(a: Pick<AltegioAuth, "partnerToken" | "userToken">): string {
  return `Bearer ${a.partnerToken}${a.userToken ? `, User ${a.userToken}` : ""}`;
}

export async function altegioCall<T = unknown>(a: AltegioAuth, method: "GET" | "POST", path: string, o: { query?: Record<string, string | number | undefined>; body?: unknown } = {}): Promise<AltegioEnvelope<T>> {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined && v !== "") q.set(k, String(v));
  const url = `${a.baseUrl.replace(/\/$/, "")}${path}${q.size ? `?${q}` : ""}`;
  let lastErr: AltegioError | null = null;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    await limiter.take();
    requestCounter++;
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method,
        headers: { Authorization: authHeader(a), Accept: "application/vnd.api.v2+json", "Content-Type": "application/json" },
        ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}),
      });
    } catch {
      lastErr = new AltegioError("network", 0, path);
      await clock.sleep(backoff(attempt, null));
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      lastErr = new AltegioError(res.status === 429 ? "rate" : "server", res.status, path);
      await clock.sleep(backoff(attempt, res.headers.get("retry-after")));
      continue;
    }
    let body: AltegioEnvelope<T>;
    try { body = (await res.json()) as AltegioEnvelope<T>; } catch { body = {}; }
    if (res.status === 401) throw new AltegioError("auth", 401, path);
    if (res.status === 403) throw new AltegioError("forbidden", 403, path);
    if (res.status === 404) throw new AltegioError("not_found", 404, path);
    if (!res.ok || body.success === false) throw new AltegioError("bad", res.status, path);
    return body;
  }
  throw lastErr ?? new AltegioError("network", 0, path);
}

/** Pause before the next try: `Retry-After` (seconds) when given, else 2, 4, 8, 16 s (max 30 s). */
export function backoff(attempt: number, retryAfter: string | null): number {
  const s = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(s) && s >= 0) return Math.min(60_000, s * 1000);
  return Math.min(30_000, 1000 * 2 ** attempt);
}

/** Altegio dates: ISO with an offset, or «YYYY-MM-DD HH:mm:ss» in the time zone of the location. Null for empty / zero dates. */
export function altegioDate(v: unknown, tz: string): Date | null {
  if (typeof v !== "string" || !v.trim() || v.startsWith("0000")) return null;
  const s = v.trim();
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) { const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d; }
  const iso = s.length === 10 ? `${s}T00:00:00` : s.replace(" ", "T");
  const d = fromZonedTime(iso, tz);
  return Number.isNaN(d.getTime()) ? null : d;
}
export const altegioDay = (v: unknown, tz: string): string | null => { const d = altegioDate(v, tz); return d ? formatInTimeZone(d, tz, "yyyy-MM-dd") : null; };
export const num = (v: unknown): number => { const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v); return Number.isFinite(n) ? n : 0; };
