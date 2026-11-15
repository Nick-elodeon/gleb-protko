"use client";
import type { ReactNode } from "react";
import { Dialog } from "./dialog";

/** Подтверждение вместо window.confirm: тот же Dialog (фокус-ловушка, Esc), кнопка подтверждения блокируется на время запроса. */
export function ConfirmDialog({ open, onClose, onConfirm, title, description, confirmLabel = "Подтвердить", cancelLabel = "Отмена", danger, busy }: {
  open: boolean; onClose: () => void; onConfirm: () => void | Promise<void>; title: string; description?: ReactNode;
  confirmLabel?: string; cancelLabel?: string; danger?: boolean; busy?: boolean;
}) {
  return (
    <Dialog open={open} onClose={() => !busy && onClose()} persistent={busy} size="sm" title={title} description={description}
      footer={<>
        <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={onClose}>{cancelLabel}</button>
        <button type="button" className={danger ? "btn-primary min-h-[44px] !bg-bad" : "btn-primary min-h-[44px]"} disabled={busy} onClick={() => void onConfirm()}>{busy ? "…" : confirmLabel}</button>
      </>} />
  );
}
