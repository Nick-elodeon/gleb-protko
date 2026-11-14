"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { api } from "./forms";

export function DealStepper({ id, stages, current, status }: { id: string; stages: { key: string; label: string }[]; current: string; status: string }) {
  const router = useRouter();
  const idx = stages.findIndex((s) => s.key === current);
  const [busy, setBusy] = useState(false);
  const go = async (key: string) => { setBusy(true); try { await api(`/api/deals/${id}`, "PATCH", { stage: key }); router.refresh(); } finally { setBusy(false); } };
  return (
    <ol className="flex overflow-x-auto rounded-xl border border-line bg-white">
      {stages.map((s, i) => (
        <li key={s.key} className="min-w-[120px] flex-1">
          <button disabled={busy || status !== "open"} onClick={() => go(s.key)} aria-current={i === idx ? "step" : undefined}
            className={clsx("h-full w-full border-r border-line px-3 py-2.5 text-left text-[13px] font-semibold transition-colors last:border-r-0",
              i < idx && "bg-primary/[0.07] text-ink", i === idx && "bg-primary text-white", i > idx && "text-muted hover:bg-stone")}>
            <span className="num mr-1.5 opacity-60">{i + 1}</span>{s.label}
          </button>
        </li>
      ))}
    </ol>
  );
}

export function DealOutcome({ id, status, business, contactId }: { id: string; status: string; business: string; contactId: string }) {
  const router = useRouter();
  const [lost, setLost] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const set = async (s: "won" | "lost" | "open") => {
    try { await api(`/api/deals/${id}`, "PATCH", { status: s, lostReason: s === "lost" ? reason : undefined }); setLost(false); router.refresh(); }
    catch (e) { setErr((e as Error).message); }
  };
  if (status !== "open") return (
    <div className="flex flex-wrap items-center gap-2">
      <span className={clsx("chip", status === "won" ? "bg-ok/10 text-ok" : "bg-bad/10 text-bad")}>{status === "won" ? "Выиграна" : "Проиграна"}</span>
      {status === "won" && business === "homestory" && <a href={`/orders/new?contact=${contactId}&deal=${id}`} className="btn-primary">Создать заказ</a>}
      <button className="btn-quiet" onClick={() => set("open")}>Вернуть в работу</button>
    </div>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button className="btn btn bg-ok text-white hover:bg-ok/90" onClick={() => set("won")}>Выиграна</button>
      <button className="btn-danger" onClick={() => setLost((v) => !v)}>Проиграна</button>
      {lost && (
        <form className="flex w-full gap-2" onSubmit={(e) => { e.preventDefault(); set("lost"); }}>
          <select required className="input max-w-xs" value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">Причина</option><option>Дорого</option><option>Выбрали конкурента</option><option>Не отвечает</option><option>Не подошли сроки</option><option>Передумал</option><option>Другое</option>
          </select>
          <button className="btn-danger">Сохранить</button>
        </form>
      )}
      {err && <span className="text-sm text-bad">{err}</span>}
    </div>
  );
}
