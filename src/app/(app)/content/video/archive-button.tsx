"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api-client";
import { ConfirmDialog } from "@/components/ui/confirm";
import { t } from "@/i18n";

/** «В архив» (with a confirm) on an active project; «Вернуть» (one click) on the «Архив» tab (P2-14: archived projects could not come back). */
export function ArchiveButton({ id, archived = false }: { id: string; archived?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [err, setErr] = useState("");
  if (archived) return (
    <>
      <button type="button" className="btn-quiet min-h-[36px] !px-2 text-xs" disabled={busy} data-testid="video-restore"
        onClick={async () => { setBusy(true); setErr(""); try { await api(`/api/video/projects/${id}`, { method: "PATCH", body: { archived: false } }); router.refresh(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); } }}>
        {busy ? t("montage.start.wp1.restoring") : t("montage.start.wp1.restore")}</button>
      {err && <span role="alert" className="text-bad-text">{err}</span>}
    </>
  );
  return (
    <>
      <button type="button" className="btn-quiet min-h-[36px] !px-2 text-xs" disabled={busy} onClick={() => setAsk(true)}>{t("content.archiveButton.vArhiv")}</button>
      {err && <span role="alert" className="text-bad-text">{err}</span>}
      <ConfirmDialog open={ask} onClose={() => setAsk(false)} busy={busy} title={t("content.archiveButton.ubratRolikVArhiv")} description={t("content.archiveButton.izSpiskaOnPropadet")} confirmLabel={t("content.archiveButton.vArhiv")}
        onConfirm={async () => {
          setBusy(true); setErr("");
          try { await api(`/api/video/projects/${id}`, { method: "PATCH", body: { archived: true } }); setAsk(false); router.refresh(); } catch (e) { setErr(errorMessage(e)); setAsk(false); } finally { setBusy(false); }
        }} />
    </>
  );
}
