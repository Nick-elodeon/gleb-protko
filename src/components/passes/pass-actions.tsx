"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { toRigaLocalInput } from "@/components/ui/datetime";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";

/** Renew and cancel a pass. Cancelling asks for confirmation. */
export function PassActions({ id, title, total, canCancel }: { id: string; title: string; total: number | null; canCancel: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [dlg, setDlg] = useState<null | "extend" | "cancel">(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [until, setUntil] = useState<string | null>(null);
  const [add, setAdd] = useState("");

  async function go(body: Record<string, unknown>, ok: string) {
    if (busy) return;
    setBusy(true); setErr(null);
    try { await api(`/api/passes/${id}`, { method: "POST", body }); toast.ok(ok); setDlg(null); router.refresh(); } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <div className="flex gap-1">
        <button type="button" className="btn-ghost min-h-[40px] px-3 text-xs" onClick={() => { setErr(null); setDlg("extend"); }}>Продлить</button>
        {canCancel && <button type="button" className="btn-quiet min-h-[40px] text-xs" onClick={() => { setErr(null); setDlg("cancel"); }}>Отменить</button>}
      </div>
      <Dialog open={dlg === "extend"} onClose={() => setDlg(null)} title={`Продлить «${title}»`} description="Укажите новую дату окончания и/или добавьте сеансы. Остаток пересчитается сам."
        footer={<><button type="button" className="btn-ghost" onClick={() => setDlg(null)}>Закрыть</button>
          <button type="button" className="btn-primary" disabled={busy} onClick={() => void go({ action: "extend", validUntil: until ? toRigaLocalInput(until).slice(0, 10) : undefined, addSessions: add ? Number(add) : undefined }, "Абонемент продлён")}>Продлить</button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <DateTimeField dateOnly label="Новая дата окончания" value={until} onChange={setUntil} />
          {total !== null && <div><label className="label" htmlFor={`add-${id}`}>Добавить сеансов</label><input id={`add-${id}`} className="input num" inputMode="numeric" value={add} onChange={(e) => setAdd(e.target.value.replace(/\D/g, ""))} placeholder="0" /></div>}
        </div>
        {err && <p role="alert" className="mt-3 text-sm font-semibold text-bad">{err}</p>}
      </Dialog>
      <Dialog open={dlg === "cancel"} onClose={() => setDlg(null)} title={`Отменить «${title}»?`} description="Абонемент перестанет действовать. Уже проведённые визиты останутся. Деньги за него верните вручную."
        footer={<><button type="button" className="btn-ghost" onClick={() => setDlg(null)}>Не отменять</button><button type="button" className="btn-danger" disabled={busy} onClick={() => void go({ action: "cancel" }, "Абонемент отменён")}>Отменить абонемент</button></>}>
        {err && <p role="alert" className="text-sm font-semibold text-bad">{err}</p>}
      </Dialog>
    </>
  );
}
