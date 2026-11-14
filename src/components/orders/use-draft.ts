"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Черновик формы в localStorage: ввод не теряется при обрыве сети, перезагрузке или сбое сервера (замер в подвале, слабый LTE).
 * `load()` — прочитать сохранённый черновик (или null), `save(v)` — записать, `clear()` — после успешного сохранения на сервере.
 */
export function useDraft<T>(key: string) {
  const k = `gp:draft:${key}`;
  const load = useCallback((): T | null => {
    try { const s = localStorage.getItem(k); return s ? (JSON.parse(s) as T) : null; } catch { return null; }
  }, [k]);
  const save = useCallback((v: T) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* квота/приватный режим: не критично */ } }, [k]);
  const clear = useCallback(() => { try { localStorage.removeItem(k); } catch { /* ignore */ } }, [k]);
  return { load, save, clear };
}

/** Повторное использование: true, пока браузер без сети (для баннера «не сохранено»). */
export function useOnline() {
  const [online, setOnline] = useState(true);
  const ref = useRef(true);
  useEffect(() => {
    const up = () => { ref.current = true; setOnline(true); }, down = () => { ref.current = false; setOnline(false); };
    setOnline(navigator.onLine);
    window.addEventListener("online", up); window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  return online;
}
