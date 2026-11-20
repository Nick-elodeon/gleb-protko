"use client";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Icon } from "../ui";
import { errorMessage } from "@/lib/api-client";

/** `info` — прежнее имя нейтрального тона (цвета у него нет); новый код пишет `neutral`. */
type Tone = "ok" | "bad" | "neutral" | "info";
export type ToastInput = { text: string; tone?: Tone; action?: { label: string; onClick: () => void }; ms?: number };
type Item = ToastInput & { id: number };
type Ctx = {
  show: (t: ToastInput) => number; ok: (text: string) => void; error: (e: unknown, fallback?: string) => void; dismiss: (id: number) => void;
  /** «Сделано · Отменить» на 8 с. Обратимое действие выполняется сразу, откат — по кнопке. Не вызывается, если время вышло. */
  undo: (text: string, onUndo: () => void | Promise<void>, ms?: number) => number;
};
/** Сколько висит тост с «Отменить» (SPEC §8.3, правило 2). */
export const UNDO_MS = 8000;

const C = createContext<Ctx | null>(null);

/** `const toast = useToast(); toast.ok("Сохранено"); toast.error(e)` — ошибка из api() покажет её конкретный текст. */
export function useToast(): Ctx {
  const c = useContext(C);
  if (!c) return { show: () => 0, ok: () => {}, error: () => {}, dismiss: () => {}, undo: () => 0 };
  return c;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((l) => l.filter((x) => x.id !== id)), []);
  const show = useCallback((t: ToastInput) => {
    const id = ++seq.current;
    setItems((l) => [...l.slice(-3), { ...t, id }]);
    const ms = t.ms ?? (t.tone === "bad" ? 8000 : t.action ? 8000 : 4000);
    setTimeout(() => dismiss(id), ms);
    return id;
  }, [dismiss]);
  const value = useMemo<Ctx>(() => ({
    show, dismiss,
    undo: (text, onUndo, ms = UNDO_MS) => show({
      text, tone: "ok", ms,
      action: { label: "Отменить", onClick: () => { Promise.resolve(onUndo()).then(() => show({ text: "Отменено", tone: "neutral", ms: 2500 }), (e) => show({ text: errorMessage(e, "Не удалось отменить"), tone: "bad" })); } },
    }),
    ok: (text) => void show({ text, tone: "ok" }),
    error: (e, fallback) => void show({ text: errorMessage(e, fallback), tone: "bad" }),
  }), [show, dismiss]);
  return (
    <C.Provider value={value}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[76px] z-toast flex flex-col items-center gap-2 px-4 lg:bottom-6">
        {items.map((t) => (
          <div key={t.id} role={t.tone === "bad" ? "alert" : "status"}
            className={clsx("pointer-events-auto relative flex w-full max-w-md items-start gap-3 overflow-hidden rounded-xl border bg-white px-4 py-3 text-sm shadow-pop",
              t.tone === "bad" ? "border-bad/40" : t.tone === "ok" ? "border-ok/40" : "border-line")}>
            <Icon name={t.tone === "bad" ? "alert" : t.tone === "ok" ? "check" : "bell"} className={clsx("mt-0.5 h-4 w-4 shrink-0", t.tone === "bad" ? "text-bad-text" : t.tone === "ok" ? "text-ok-text" : "text-muted")} />
            <span className="min-w-0 flex-1 text-ink">{t.text}</span>
            {t.action && <button className="shrink-0 min-h-[28px] font-semibold text-primary hover:underline" onClick={() => { t.action!.onClick(); dismiss(t.id); }}>{t.action.label}</button>}
            <button className="shrink-0 text-muted hover:text-ink" aria-label="Закрыть уведомление" onClick={() => dismiss(t.id)}><Icon name="x" className="h-4 w-4" /></button>
            {t.action && <span aria-hidden className="toast-timer absolute inset-x-0 bottom-0 h-0.5 bg-primary/40" style={{ ["--toast-ms" as string]: `${t.ms ?? UNDO_MS}ms` }} />}
          </div>
        ))}
      </div>
    </C.Provider>
  );
}
