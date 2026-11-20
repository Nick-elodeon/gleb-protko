"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";

type Props = { period: string; status: "open" | "closed"; failing: number; pending: boolean; closable: boolean };

/** Owner's buttons: ask to close (goes to «Решения»), close with remarks (explicit confirmation), reopen with a reason. */
export function CloseActions({ period, status, failing, pending, closable }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(pending);
  const [reopen, setReopen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmForce, setConfirmForce] = useState(false);
  const lock = useRef(false);

  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setErr(null);
    try { await fn(); } catch (x) { setErr(errorMessage(x)); } finally { lock.current = false; setBusy(false); }
  }
  const ask = (force: boolean) => run(async () => {
    await api("/api/money/close", { method: "POST", body: { period, force } });
    toast.ok("Запрос создан: подтвердите в «Решениях»"); setSent(true); router.refresh();
  });
  const doReopen = (e: React.FormEvent) => { e.preventDefault(); void run(async () => {
    if (reason.trim().length < 5) throw new Error("Напишите причину, не короче 5 символов.");
    await api("/api/money/close/reopen", { method: "POST", body: { period, reason } });
    toast.ok("Месяц открыт заново"); setReopen(false); setReason(""); router.refresh();
  }); };

  if (status === "closed") {
    return (
      <div className="space-y-2">
        {!reopen ? <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setReopen(true)}>Открыть заново</button> : (
          <form onSubmit={doReopen} className="space-y-2">
            <label className="block text-sm font-medium" htmlFor="reopen-reason">Причина (попадёт в журнал)</label>
            <input id="reopen-reason" className="input w-full max-w-md" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus placeholder="Например: бухгалтер просит поправить сумму расхода" />
            <div className="flex flex-wrap gap-2"><button className="btn-primary min-h-[44px]" disabled={busy}>Открыть месяц</button><button type="button" className="btn-ghost min-h-[44px]" onClick={() => setReopen(false)}>Отмена</button></div>
          </form>
        )}
        {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
      </div>
    );
  }
  if (!closable) return <p className="text-sm text-muted">Текущий месяц ещё идёт: закрывать можно только завершённые месяцы.</p>;
  return (
    <div className="space-y-3">
      {sent && <p className="rounded-xl border border-primary/30 bg-primary/[0.05] px-4 py-3 text-sm" data-close-pending>Запрос на закрытие создан. Подтвердите его в <Link className="font-semibold text-primary" href="/decisions">«Решениях»</Link>: месяц закроется после вашего «Закрыть месяц» там.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy || failing > 0} onClick={() => ask(false)} title={failing > 0 ? "Сначала исправьте непройденные проверки" : undefined}>Закрыть месяц</button>
        {failing > 0 && <label className="flex min-h-[44px] items-center gap-2 text-sm"><input type="checkbox" checked={confirmForce} onChange={(e) => setConfirmForce(e.target.checked)} />Закрыть с замечаниями ({failing})</label>}
        {failing > 0 && confirmForce && <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => ask(true)}>Запросить закрытие с замечаниями</button>}
      </div>
      {err && <p role="alert" className="text-sm text-bad-text">{err}</p>}
    </div>
  );
}
