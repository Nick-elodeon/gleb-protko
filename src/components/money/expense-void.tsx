"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/toast";
import { api, errorMessage } from "@/lib/api-client";

export function ExpenseVoid({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const lock = useRef(false);
  const go = async (e: React.FormEvent) => {
    e.preventDefault();
    if (lock.current) return;
    if (reason.trim().length < 2) { setErr("Укажите причину."); return; }
    lock.current = true; setErr(null);
    try { await api(`/api/money/expenses/${id}/void`, { method: "POST", body: { reason } }); toast.ok("Расход аннулирован"); router.refresh(); setOpen(false); }
    catch (x) { setErr(errorMessage(x)); } finally { lock.current = false; }
  };
  if (!open) return <button className="btn-quiet text-bad-text" onClick={() => setOpen(true)}>Аннулировать</button>;
  return <form onSubmit={go} className="flex flex-wrap items-center gap-2"><input className="input w-48" aria-label="Причина" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Причина" autoFocus /><button className="btn-ghost">Подтвердить</button>{err && <span role="alert" className="text-sm text-bad-text">{err}</span>}</form>;
}
