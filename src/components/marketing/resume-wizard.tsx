"use client";
/**
 * ResumeWizard (M4-8): only the campaigns that worked before the stop are offered, ticked by default; the owner confirms with the code;
 * a cabinet that does not answer shows «Неизвестно: проверьте в кабинете» per campaign (no automatic repeat). A manager sends a request
 * to «Решения» instead (the owner or the delegate decides).
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useStepUp } from "@/components/security/step-up";
import { needsStepUp, postJson } from "./protect/post";

type Row = { objectId: string; name: string; platform: string; now: string | null; checked: boolean };
type Result = Record<string, { status: string; message: string }>;

export function ResumeWizard({ scope, name, owner }: { scope: string; name: string; owner: boolean }) {
  const router = useRouter(); const toast = useToast();
  const { guard, dialog } = useStepUp();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [res, setRes] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    fetch(`/api/ads/stop?resume=${scope}`, { credentials: "same-origin" }).then((r) => r.json()).then((j: { rows?: Row[] }) => { setRows(j.rows ?? []); setPick((j.rows ?? []).filter((x) => x.checked).map((x) => x.objectId)); }).catch(() => setRows([]));
  }, [open, scope]);
  async function go() {
    setBusy(true);
    const r = owner
      ? await guard(() => postJson<{ results: Result }>("/api/ads/stop", { action: "resume", scope, objectIds: pick }), needsStepUp)
      : await postJson("/api/ads/stop", { action: "request_release", scope, objectIds: pick });
    setBusy(false);
    if (!r.ok) { toast.error(r.data.error ?? "Не получилось"); return; }
    if (owner) { setRes((r.data as { results: Result }).results); toast.ok("Стоп снят"); router.refresh(); }
    else { toast.ok("Просьба отправлена в «Решения»"); setOpen(false); }
  }
  return (
    <>
      <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setOpen(true)}>{owner ? "Возобновить" : "Попросить снять стоп"}</button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="sm" title={`Возобновить: ${name}`} description="Только кампании, которые работали до стопа. Остальные включаются вручную через «Решения»."
        footer={res ? <button type="button" className="btn-primary min-h-[44px]" onClick={() => setOpen(false)}>Готово</button> : <>
          <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => setOpen(false)}>Отмена</button>
          <button type="button" className="btn-primary min-h-[44px]" disabled={busy || rows === null} onClick={() => void go()}>{busy ? "…" : owner ? `Снять стоп и включить ${pick.length}` : "Отправить просьбу"}</button>
        </>}>
        {rows === null ? <p className="text-sm">Загружаем…</p> : rows.length === 0 ? <p className="text-sm text-muted">До стопа активных кампаний не было: снимется только блок изменений.</p> : (
          <ul className="space-y-1 text-sm">
            {rows.map((r) => (
              <li key={r.objectId}>
                <label className="flex min-h-[44px] items-center gap-2">
                  <input type="checkbox" disabled={!!res} checked={pick.includes(r.objectId)} onChange={() => setPick((p) => (p.includes(r.objectId) ? p.filter((x) => x !== r.objectId) : [...p, r.objectId]))} />
                  <span>{r.platform === "google" ? "Google" : "Meta"} «{r.name}» <span className="text-muted">({/PAUSED/i.test(r.now ?? "") ? "на паузе" : "работает"})</span></span>
                </label>
                {res?.[r.objectId] && <p className={res[r.objectId].status === "ok" ? "pl-7 text-ok-text" : "pl-7 font-semibold text-bad-text"}>{res[r.objectId].status === "unknown" ? "Неизвестно: проверьте в кабинете" : res[r.objectId].status === "ok" ? "Включено" : res[r.objectId].message}</p>}
              </li>
            ))}
          </ul>
        )}
      </Dialog>
      {dialog}
    </>
  );
}
