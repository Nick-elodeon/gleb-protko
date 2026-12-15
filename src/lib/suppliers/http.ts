/**
 * Polite HTTP to the suppliers (it is the owner's own account): at most 4 requests at a time per supplier, a small pause between
 * starts, 8 s timeout, 2 retries on a network error / timeout / 5xx (never on 4xx). `fetch` is the global one (mocked in tests).
 */
import type { AnySupplier } from "../db/schema/suppliers";
import { agentFor, chainErrorOf, knownAgent, requestVia } from "./tls";

export class SupplierError extends Error {
  /** auth — login refused; session — the session ended; size — size not allowed; choice — a required choice (colour, fabric…) is missing or not found, so there is no honest price; network — no answer; bad — unexpected answer. */
  constructor(public code: "auth" | "session" | "network" | "bad" | "off" | "size" | "choice", message: string, public status = 0) {
    super(message);
    this.name = "SupplierError";
  }
}

export const LIMITS = { concurrent: 4, gapMs: 150, timeoutMs: 8000, retries: 2 };

type Slot = { active: number; queue: (() => void)[]; lastStart: number };
const g = globalThis as unknown as { __supplierSlots?: Map<string, Slot> };
const slots = () => (g.__supplierSlots ??= new Map());

async function acquire(s: AnySupplier): Promise<() => void> {
  const m = slots();
  const slot = m.get(s) ?? { active: 0, queue: [], lastStart: 0 };
  m.set(s, slot);
  if (slot.active >= LIMITS.concurrent) await new Promise<void>((r) => slot.queue.push(r));
  slot.active++;
  const wait = slot.lastStart + LIMITS.gapMs - Date.now();
  slot.lastStart = Math.max(Date.now(), slot.lastStart + LIMITS.gapMs);
  if (wait > 0 && LIMITS.gapMs > 0) await new Promise((r) => setTimeout(r, wait));
  return () => { slot.active--; slot.queue.shift()?.(); };
}

/** One request with the limiter, timeout and retries. Returns the Response of the last attempt (4xx as is). */
export async function politeFetch(s: AnySupplier, url: string, init: RequestInit): Promise<Response> {
  let last: unknown = null;
  for (let attempt = 0; attempt <= LIMITS.retries; attempt++) {
    const release = await acquire(s);
    try {
      const host = new URL(url).hostname;
      const via = url.startsWith("https:") ? knownAgent(host) : null;
      let res: Response;
      if (via) res = await requestVia(via, url, init, LIMITS.timeoutMs);
      else {
        try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(LIMITS.timeoutMs) }); }
        catch (e) {
          // the server's certificate chain is incomplete (dborders.com): fetch the intermediate like a browser does, then verify fully
          if (!chainErrorOf(e)) throw e;
          const agent = await agentFor(host).catch((x: unknown) => { throw new SupplierError("network", `TLS chain of ${host}: ${x instanceof Error ? x.message : String(x)}`); });
          if (!agent) throw e;
          res = await requestVia(agent, url, init, LIMITS.timeoutMs);
        }
      }
      if (res.status >= 500 && attempt < LIMITS.retries) { last = new SupplierError("network", `HTTP ${res.status}`, res.status); continue; }
      return res;
    } catch (e) {
      last = e;
    } finally {
      release();
    }
    if (attempt < LIMITS.retries) await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
  }
  if (last instanceof SupplierError) throw last;
  const c = (last as { cause?: { code?: string; message?: string } } | null)?.cause;
  throw new SupplierError("network", `${last instanceof Error ? `${last.name}: ${last.message}` : "network"}${c ? ` (${c.code ?? c.message ?? ""})` : ""}`);
}
