"use client";
/**
 * Step-up on the client (wave 4): a dangerous action answered «подтвердите кодом» opens this dialog; after a correct
 * code (POST /api/auth/step-up, valid 5 minutes) the action runs again by itself.
 *
 *   const { guard, dialog } = useStepUp();
 *   const r = await guard(() => post(body), (r) => r.stepUp === true);
 *   return <>{form}{dialog}</>;
 */
import { useCallback, useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";

export function useStepUp() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<((ok: boolean) => void) | null>(null);

  const ask = useCallback(() => new Promise<boolean>((resolve) => {
    pending.current = resolve;
    setCode(""); setError(null); setOpen(true);
  }), []);

  const finish = (ok: boolean) => {
    setOpen(false);
    pending.current?.(ok);
    pending.current = null;
  };

  const guard = useCallback(async <T,>(fn: () => Promise<T>, needs: (r: T) => boolean): Promise<T> => {
    const r = await fn();
    if (!needs(r)) return r;
    if (!(await ask())) return r;
    return fn();
  }, [ask]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // The dialog is portalled, but React events still bubble to the form that opened it (e.g. the password form).
    e.stopPropagation();
    setBusy(true); setError(null);
    const res = await fetch("/api/auth/step-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (res.ok) finish(true);
    else setError(j.error ?? "Код не подошёл");
  };

  const dialog = (
    <Dialog open={open} onClose={() => finish(false)} size="sm" title="Подтвердите кодом" description="Код из приложения-аутентификатора или резервный код. Подтверждение действует 5 минут.">
      <form onSubmit={submit} className="space-y-3">
        <label className="block">
          <span className="label">Код</span>
          <input autoFocus inputMode="numeric" autoComplete="one-time-code" className="input w-full text-[18px] tracking-[0.2em]" value={code} onChange={(e) => setCode(e.target.value)} maxLength={20} required />
        </label>
        {error && <p role="alert" className="text-sm font-semibold text-bad-text">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-ghost min-h-[44px]" onClick={() => finish(false)}>Отмена</button>
          <button className="btn-primary min-h-[44px]" disabled={busy || code.trim().length < 6}>{busy ? "Проверяем…" : "Подтвердить"}</button>
        </div>
      </form>
    </Dialog>
  );
  return { guard, dialog };
}
