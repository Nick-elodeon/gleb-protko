"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

/** «Отложить на 3 дня» and «Закрыть» (a reason is required: the rule learns from it). */
export function CardActions({ id, canDecide }: { id: string; canDecide: boolean }) {
  const router = useRouter(); const toast = useToast();
  const [open, setOpen] = useState(false); const [reason, setReason] = useState(""); const [suppress, setSuppress] = useState(false); const [busy, setBusy] = useState(false);
  if (!canDecide) return <span className="text-sm text-muted">Решение принимает владелец или менеджер.</span>;
  async function send(body: unknown, ok: string) {
    if (busy) return; setBusy(true);
    try { await api(`/api/marketing/cards/${id}`, { method: "POST", body }); toast.ok(ok); router.refresh(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <>
      <button type="button" className="btn-ghost" disabled={busy} onClick={() => send({ action: "snooze" }, "Отложено на 3 дня")}>Отложить на 3 дня</button>
      {!open ? <button type="button" className="btn-ghost" onClick={() => setOpen(true)}>Закрыть</button> : (
        <form className="flex w-full flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); send({ action: "dismiss", reason, suppress }, "Закрыто"); }}>
          <label className="sr-only" htmlFor={`why-${id}`}>Почему закрываете</label>
          <input id={`why-${id}`} className="input min-w-0 flex-1" placeholder="Почему закрываете (хотя бы три буквы)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required minLength={3} />
          <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={suppress} onChange={(e) => setSuppress(e.target.checked)} />Не показывать такое</label>
          <button type="submit" className="btn-primary" disabled={busy || reason.trim().length < 3}>Закрыть карточку</button>
        </form>
      )}
    </>
  );
}
