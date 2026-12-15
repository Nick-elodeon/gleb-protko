/**
 * Polite HTTP to the suppliers (it is the owner's own account): at most 4 requests at a time per supplier, a small pause between
 * starts, 8 s timeout, 2 retries on a network error / timeout / 5xx (never on 4xx). `fetch` is the global one (mocked in tests).
 */
import type { SupplierId } from "../db/schema/suppliers";

export class SupplierError extends Error {
  /** auth — login refused; session — the session ended; size — size not allowed; network — no answer; bad — unexpected answer. */
  constructor(public code: "auth" | "session" | "network" | "bad" | "off" | "size", message: string, public status = 0) {
    super(message);
    this.name = "SupplierError";
  }
}

export const LIMITS = { concurrent: 4, gapMs: 150, timeoutMs: 8000, retries: 2 };

type Slot = { active: number; queue: (() => void)[]; lastStart: number };
const g = globalThis as unknown as { __supplierSlots?: Map<string, Slot> };
const slots = () => (g.__supplierSlots ??= new Map());

async function acquire(s: SupplierId): Promise<() => void> {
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
export async function politeFetch(s: SupplierId, url: string, init: RequestInit): Promise<Response> {
  let last: unknown = null;
  for (let attempt = 0; attempt <= LIMITS.retries; attempt++) {
    const release = await acquire(s);
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(LIMITS.timeoutMs) });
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
