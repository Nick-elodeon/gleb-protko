"use client";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Icon } from "../ui";
import { errorMessage } from "@/lib/api-client";

type Tone = "ok" | "bad" | "info";
export type ToastInput = { text: string; tone?: Tone; action?: { label: string; onClick: () => void }; ms?: number };
type Item = ToastInput & { id: number };
type Ctx = { show: (t: ToastInput) => number; ok: (text: string) => void; error: (e: unknown, fallback?: string) => void; dismiss: (id: number) => void };

const C = createContext<Ctx | null>(null);

/** `const toast = useToast(); toast.ok("Сохранено"); toast.error(e)` — ошибка из api() покажет её конкретный текст. */
export function useToast(): Ctx {
  const c = useContext(C);
  if (!c) return { show: () => 0, ok: () => {}, error: () => {}, dismiss: () => {} };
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
    ok: (text) => void show({ text, tone: "ok" }),
    error: (e, fallback) => void show({ text: errorMessage(e, fallback), tone: "bad" }),
  }), [show, dismiss]);
  return (
    <C.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-[76px] z-[70] flex flex-col items-center gap-2 px-4 lg:bottom-6">
        {items.map((t) => (
          <div key={t.id} role={t.tone === "bad" ? "alert" : "status"} aria-live={t.tone === "bad" ? "assertive" : "polite"}
            className={clsx("pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-xl border bg-white px-4 py-3 text-sm shadow-pop",
              t.tone === "bad" ? "border-bad/40" : t.tone === "ok" ? "border-ok/40" : "border-line")}>
            <Icon name={t.tone === "bad" ? "alert" : t.tone === "ok" ? "check" : "bell"} className={clsx("mt-0.5 h-4 w-4 shrink-0", t.tone === "bad" ? "text-bad" : t.tone === "ok" ? "text-ok" : "text-muted")} />
            <span className="min-w-0 flex-1 text-ink">{t.text}</span>
            {t.action && <button className="shrink-0 font-semibold text-primary hover:underline" onClick={() => { t.action!.onClick(); dismiss(t.id); }}>{t.action.label}</button>}
            <button className="shrink-0 text-muted hover:text-ink" aria-label="Закрыть уведомление" onClick={() => dismiss(t.id)}><Icon name="x" className="h-4 w-4" /></button>
          </div>
        ))}
      </div>
    </C.Provider>
  );
}
