"use client";
import { useCallback, useRef, useState } from "react";

/**
 * Protection against double clicks in every form: `run(fn)` ignores a second call while the first is in flight
 * (the ref flips synchronously, before React re-renders the disabled button), and `busy` drives `disabled` / the button label.
 */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const flying = useRef(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (flying.current) return undefined;
    flying.current = true;
    setBusy(true);
    try { return await fn(); } finally { flying.current = false; setBusy(false); }
  }, []);
  return { busy, run };
}

const uuid = () =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = (Math.random() * 16) | 0; return (c === "x" ? r : (r & 3) | 8).toString(16); });

/**
 * Idempotency key of a form: the same key is sent with every attempt (double click, retry after a timeout), so the server creates
 * the record once. Call `renew()` after a successful save so the next record gets a new key.
 */
export function useClientKey() {
  const ref = useRef<string>("");
  if (!ref.current) ref.current = uuid();
  return { get: () => ref.current, renew: () => { ref.current = uuid(); } };
}
