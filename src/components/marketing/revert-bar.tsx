"use client";
/**
 * «Применено … · Глеб · [Вернуть как было]» (M3-7 RevertBar, `12` §3.7, Р-23): 30 days or until the object changed again. A blocked
 * revert explains why («С тех пор кампания менялась…»). The revert itself is a new decision (preview of the reverse step).
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Riga" }).format(new Date(iso)) : "—");

export function RevertBar({ actionId, at, by, blocker, canAct }: { actionId: string; at: string | null; by: string | null; blocker: string | null; canAct: boolean }) {
  const router = useRouter(); const toast = useToast();
  const [ask, setAsk] = useState(false); const [busy, setBusy] = useState(false);
  async function revert() {
    if (busy) return; setBusy(true);
    try { await api("/api/ads/actions", { method: "POST", body: { revertOf: actionId } }); toast.ok("Возврат подготовлен: решение в «Решениях»"); router.refresh(); }
    catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); setAsk(false); }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2 text-sm" data-testid="revert-bar">
      <span>Применено {when(at)}{by ? ` · ${by}` : ""}</span>
      {blocker ? <span className="text-muted">{blocker}</span> : canAct && (!ask
        ? <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setAsk(true)}>Вернуть как было</button>
        : <span className="flex flex-wrap items-center gap-2" role="group" aria-label="Подтвердите возврат">
            <span className="text-muted">Откат тоже правка: для бюджета он может ещё раз сбросить обучение.</span>
            <button type="button" className="btn-primary min-h-[44px]" disabled={busy} onClick={revert}>Подготовить возврат</button>
            <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setAsk(false)}>Отмена</button>
          </span>)}
    </div>
  );
}
