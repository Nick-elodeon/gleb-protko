"use client";
import { useEffect, useSyncExternalStore } from "react";
import { t as tl, intlLocale } from "@/i18n";

/**
 * Состояние «Стоп всё» для шапки и полосы под ней. Контракт П6: `GET /api/stop` → `{ ok, state }`, `POST /api/stop { action: "stop" }` → `{ state }`.
 * Тип узкий (только то, что читает оболочка), чтобы не зависеть от `lib/stop`, пока ветки не слиты.
 * Если эндпоинта нет или он ответил ошибкой, состояние остаётся «неизвестно» (null): кнопка всё равно рисуется, полоса — нет.
 */
export type StopLite = { active: boolean; since: string | null; by: { id?: string | null; name: string } | null };

let current: StopLite | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let users = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function setStopState(s: StopLite | null) { current = s; emit(); }
export const parseStop = (j: unknown): StopLite | null => {
  const st = (j as { state?: Partial<StopLite> } | null)?.state;
  if (!st || typeof st.active !== "boolean") return null;
  return { active: st.active, since: st.since ?? null, by: st.by ? { id: st.by.id ?? null, name: st.by.name } : null };
};

export async function refreshStop(): Promise<void> {
  try {
    const r = await fetch("/api/stop", { credentials: "same-origin", cache: "no-store" });
    if (!r.ok) return;
    const s = parseStop(await r.json());
    if (s) setStopState(s);
  } catch { /* нет сети или эндпоинта: оставляем прежнее */ }
}

/** Подписка на состояние. Первый подписчик запускает опрос раз в минуту (стоп из Telegram должен появиться без перезагрузки). */
export function useStop(): StopLite | null {
  useEffect(() => {
    users++;
    if (users === 1) { void refreshStop(); timer = setInterval(() => { if (document.visibilityState === "visible") void refreshStop(); }, 60_000); }
    return () => { users--; if (users === 0 && timer) { clearInterval(timer); timer = null; } };
  }, []);
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => current, () => null);
}

/** «Всё остановлено с 14:02 (Глеб)»; null, если стоп не включён. Тот же текст, что у `stopStripText` из `lib/stop`. */
export function stopText(st: StopLite | null, tz = "Europe/Riga"): string | null {
  if (!st?.active || !st.since) return null;
  const t = new Intl.DateTimeFormat(intlLocale(), { hour: "2-digit", minute: "2-digit", timeZone: tz }).format(new Date(st.since));
  return tl("shell.stopStore.vseOstanovlenoS", { t, by: st.by ? ` (${st.by.name})` : "" });
}
