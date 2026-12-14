"use client";
import type { ReactNode } from "react";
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
