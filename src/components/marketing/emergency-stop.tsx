"use client";
/**
 * EmergencyStop (M4-8, F.1, `12` §2.6, P2-1(г), P2-17): two taps, NO code, a reason; `ConfirmDialog danger` with the numbers per business;
 * by default only the block of changes; «пауза всех кампаний» is a separate tick; the owner also has «и нераспределённые».
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { postJson } from "./protect/post";

export type StopRow = { scope: string; name: string; meta: number; google: number; dailyCents: number; on: boolean };

export function EmergencyStop({ rows, compact }: { rows: StopRow[]; compact?: boolean }) {
  const router = useRouter(); const toast = useToast();
  const [open, setOpen] = useState(false);
  const free = rows.filter((r) => !r.on);
  const [pick, setPick] = useState<string[]>(free.filter((r) => r.scope !== "_unassigned").map((r) => r.scope));
  const [reason, setReason] = useState("");
  const [pauseAll, setPauseAll] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!free.length) return null;
  const toggle = (s: string) => setPick((p) => (p.includes(s) ? p.filter((x) => x !== s) : [...p, s]));
  async function go() {
    setBusy(true);
    const r = await postJson<{ paused: number; unknown: number }>("/api/ads/stop", { action: "stop", scopes: pick, reason, pauseAll });
    setBusy(false);
    if (!r.ok) { toast.error(r.data.error ?? "Не получилось"); return; }
    toast.ok(pauseAll ? `Стоп включён: на паузе ${r.data.paused}${r.data.unknown ? `, без ответа ${r.data.unknown} — проверьте в кабинете` : ""}` : "Стоп включён: изменения, кроме пауз, заблокированы");
    setOpen(false); router.refresh();
  }
  return (
    <>
      <button type="button" className={compact ? "btn-quiet min-h-[44px] text-bad-text" : "card min-h-[44px] w-full border-2 border-bad/60 p-3 text-left font-semibold text-bad-text"} onClick={() => setOpen(true)}>
        Остановить рекламу{!compact && <span className="block text-sm font-normal text-muted">Заблокирует изменения в кабинетах, по галочке — поставит кампании на паузу. Код не нужен.</span>}
      </button>
      <Dialog open={open} onClose={() => !busy && setOpen(false)} size="sm" title="Аварийный стоп" description="Пока стоп включён, ассистент и защита не смогут менять кабинеты (кроме пауз). Снять стоп может владелец с кодом."
        footer={<>
          <button type="button" className="btn-quiet min-h-[44px]" disabled={busy} onClick={() => setOpen(false)}>Отмена</button>
          <button type="button" className="btn-primary min-h-[44px] !bg-bad" disabled={busy || !pick.length || reason.trim().length < 3} onClick={() => void go()}>{busy ? "…" : "Остановить"}</button>
        </>}>
        <fieldset className="space-y-2 text-sm">
          <legend className="font-semibold">Что остановить</legend>
          {free.map((r) => (
            <label key={r.scope} className="flex min-h-[44px] items-center gap-2">
              <input type="checkbox" checked={pick.includes(r.scope)} onChange={() => toggle(r.scope)} />
              <span>{r.scope === "_unassigned" ? "и нераспределённые" : r.name} (Meta {r.meta}, Google {r.google} кампаний, {Math.round(r.dailyCents / 100)} €/день)</span>
            </label>
          ))}
          <label className="flex min-h-[44px] items-center gap-2"><input type="checkbox" checked={pauseAll} onChange={(e) => setPauseAll(e.target.checked)} /> Поставить все эти кампании на паузу</label>
          <label className="block" htmlFor="stop-reason">Причина (обязательно)</label>
          <input id="stop-reason" className="input min-h-[44px] w-full" required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Например: странные клики ночью" />
        </fieldset>
      </Dialog>
    </>
  );
}
