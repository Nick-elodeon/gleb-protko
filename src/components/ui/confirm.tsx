"use client";
import { useCallback, useRef, useState, type ReactNode } from "react";
import { Dialog } from "./dialog";

/** Подтверждение вместо window.confirm: тот же Dialog (фокус-ловушка, Esc), кнопка подтверждения блокируется на время запроса. */
export function ConfirmDialog({ open, onClose, onConfirm, title, description, confirmLabel = "Подтвердить", cancelLabel = "Отмена", danger, busy, focusCancel }: {
  open: boolean; onClose: () => void; onConfirm: () => void | Promise<void>; title: string; description?: ReactNode;
  confirmLabel?: string; cancelLabel?: string; danger?: boolean; busy?: boolean;
  /** The focus starts on «Отмена» (a destructive step: Enter must not confirm it). */
  focusCancel?: boolean;
}) {
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} persistent={busy} size="sm" title={title} description={description}
      footer={<>
        <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={onClose} data-autofocus={focusCancel ? "" : undefined} data-testid="confirm-cancel">{cancelLabel}</button>
        <button type="button" className={danger ? "btn-primary min-h-[44px] !bg-bad" : "btn-primary min-h-[44px]"} disabled={busy} onClick={() => void onConfirm()} data-testid="confirm-ok">{busy ? "…" : confirmLabel}</button>
      </>} />
  );
}

export type AskSpec = { title: string; text?: ReactNode; ok: string; no: string; danger?: boolean };

/**
 * window.confirm() as a promise: `if (!(await ask({...}))) return;` and render `{dialog}` once in the component.
 * The buttons are named after the action («Удалить» / «Оставить»), never «ОК / Отмена».
 */
export function useConfirm() {
  const [spec, setSpec] = useState<AskSpec | null>(null);
  const resolver = useRef<((v: boolean) => void) | null>(null);
  const ask = useCallback((s: AskSpec) => new Promise<boolean>((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve; setSpec(s);
  }), []);
  const done = (v: boolean) => { const r = resolver.current; resolver.current = null; setSpec(null); r?.(v); };
  const dialog = spec ? (
    <ConfirmDialog open onClose={() => done(false)} onConfirm={() => done(true)} focusCancel={spec.danger}
      danger={spec.danger} title={spec.title} description={spec.text} confirmLabel={spec.ok} cancelLabel={spec.no} />
  ) : null;
  return { ask, dialog };
}
