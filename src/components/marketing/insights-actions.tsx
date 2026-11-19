"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { api, errorMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/toast";

/** «Обновить анализ»: builds the analysis now (the model if connected, the rules otherwise). */
export function RefreshInsights({ scope, days }: { scope: string; days: number }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false);
  async function run() {
    if (busy) return; setBusy(true);
    try {
      const r = await api<{ mode: string; throttled: boolean }>("/api/marketing/insights", { method: "POST", body: { scope, days } });
      toast.ok(r.throttled ? "Анализ только что обновляли: показан последний" : r.mode === "ai" ? "Анализ обновлён" : "Анализ обновлён по правилам");
      router.refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return <button type="button" className="btn-primary" disabled={busy} aria-busy={busy} onClick={run}>{busy ? "Анализирую…" : "Обновить анализ"}</button>;
}

type Btn = { to: "new" | "testing" | "confirmed" | "rejected"; label: string; primary?: boolean };
/** Decision buttons of one idea / hypothesis; for «проверяется» an optional note («что получилось»). */
export function ItemActions({ id, status, kind }: { id: string; status: string; kind: "idea" | "hypothesis" }) {
  const router = useRouter(); const toast = useToast(); const [busy, setBusy] = useState(false); const [note, setNote] = useState("");
  const hyp = kind === "hypothesis";
  const buttons: Btn[] = status === "new" ? [{ to: "testing", label: hyp ? "Начать проверку" : "Беру в работу", primary: true }, { to: "rejected", label: "Отклонить" }]
    : status === "testing" ? [{ to: "confirmed", label: hyp ? "Подтвердилась" : "Сделано", primary: true }, { to: "rejected", label: hyp ? "Не подтвердилась" : "Отказался" }, { to: "new", label: "Вернуть в новые" }]
    : [{ to: "new", label: "Вернуть в новые" }];
  async function go(to: Btn["to"]) {
    if (busy) return; setBusy(true);
    try {
      const r = await api<{ labItemId: string | null }>(`/api/marketing/insights/${id}`, { method: "POST", body: { status: to, note } });
      toast.ok(to === "testing" ? (r.labItemId ? "Взято в работу, идея добавлена в Лабораторию" : "Взято в работу") : "Сохранено");
      router.refresh();
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {status === "testing" && <><label className="sr-only" htmlFor={`n-${id}`}>Что получилось</label><input id={`n-${id}`} className="input min-w-0 flex-1" placeholder="Что получилось (по желанию)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></>}
      {buttons.map((b) => <button key={b.to} type="button" disabled={busy} className={b.primary ? "btn-primary" : "btn-ghost"} onClick={() => go(b.to)}>{b.label}</button>)}
    </div>
  );
}
