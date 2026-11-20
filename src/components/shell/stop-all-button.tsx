"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api-client";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { parseStop, setStopState, useStop } from "./stop-store";

export const STOP_DIALOG = {
  title: "Остановить всё?",
  text: "ИИ, сообщения клиентам, публикации и изменения рекламы встанут на паузу. Снять стоп сможет только владелец с кодом 2FA.",
  confirm: "Остановить всё",
  cancel: "Отмена",
} as const;
/** Куда ведёт «Снять стоп»: снимает владелец с кодом на странице «Без моего «Да»». */
export const RELEASE_HREF = "/autopilot?tab=limits";

/** «Стоп всё» (§4.1): контурная кнопка; на телефоне квадрат ■ с подписью «Стоп». Без step-up: стоп ставится в один тап, снимается с кодом. */
export function StopAllButton() {
  const st = useStop();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (st?.active) {
    return (
      <Link href={RELEASE_HREF} className="btn-danger min-h-[44px] !border-bad !bg-bad/10 px-2.5 focus-visible:ring-2 focus-visible:ring-ink" aria-label="Всё остановлено. Открыть, чтобы снять стоп">
        <span aria-hidden>■</span><span className="hidden xl:inline">Снять стоп</span>
      </Link>
    );
  }
  async function stop() {
    setBusy(true);
    try {
      const j = await api<unknown>("/api/stop", { method: "POST", body: { action: "stop" } });
      setStopState(parseStop(j) ?? { active: true, since: new Date().toISOString(), by: null });
      setOpen(false);
      toast.ok("Всё остановлено");
    } catch (e) { toast.error(e, "Не удалось поставить стоп. Попробуйте ещё раз."); } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-danger min-h-[44px] px-2.5 focus-visible:ring-2 focus-visible:ring-ink" aria-haspopup="dialog">
        <span aria-hidden>■</span><span className="max-lg:text-micro lg:hidden xl:inline">Стоп<span className="hidden xl:inline"> всё</span></span>
      </button>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} onConfirm={stop} busy={busy} danger
        title={STOP_DIALOG.title} description={STOP_DIALOG.text} confirmLabel={STOP_DIALOG.confirm} cancelLabel={STOP_DIALOG.cancel} />
    </>
  );
}
