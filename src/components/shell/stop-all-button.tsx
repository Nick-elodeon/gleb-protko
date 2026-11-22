"use client";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api-client";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { parseStop, setStopState, useStop } from "./stop-store";
import { t } from "@/i18n";

export const STOP_DIALOG = {
  get title() { return t("shell.stopAllButton.ostanovitVse"); },
  get text() { return t("shell.stopAllButton.iiSoobscheniyaKlientamPublikacii"); },
  get confirm() { return t("shell.stopAllButton.ostanovitVse2"); },
  get cancel() { return t("common.common.otmena"); },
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
      <Link href={RELEASE_HREF} className="btn-danger min-h-[44px] !border-bad !bg-bad/10 px-2.5 focus-visible:ring-2 focus-visible:ring-ink" aria-label={t("shell.stopAllButton.vseOstanovlenoOtkrytChtoby")}>
        <span aria-hidden>■</span><span className="hidden xl:inline">{t("common.common.snyatStop")}</span>
      </Link>
    );
  }
  async function stop() {
    setBusy(true);
    try {
      const j = await api<unknown>("/api/stop", { method: "POST", body: { action: "stop" } });
      setStopState(parseStop(j) ?? { active: true, since: new Date().toISOString(), by: null });
      setOpen(false);
      toast.ok(t("common.common.vseOstanovleno"));
    } catch (e) { toast.error(e, t("shell.stopAllButton.neUdalosPostavitStop")); } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn-danger min-h-[44px] px-2.5 focus-visible:ring-2 focus-visible:ring-ink" aria-haspopup="dialog">
        <span aria-hidden>■</span><span className="max-w-[44px] text-micro leading-[1.15] sm:max-w-none sm:text-small lg:hidden xl:inline">{t("shell.common.stop")}{t("shell.stopAllButton.vse")}</span>
      </button>
      <ConfirmDialog open={open} onClose={() => setOpen(false)} onConfirm={stop} busy={busy} danger
        title={STOP_DIALOG.title} description={STOP_DIALOG.text} confirmLabel={STOP_DIALOG.confirm} cancelLabel={STOP_DIALOG.cancel} />
    </>
  );
}
