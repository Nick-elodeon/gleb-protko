"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { send } from "./api";

/** Запуск анализа, отмена и автообновление, пока запуск идёт. Повторный клик не создаёт второй запуск (сервер вернёт идущий). */
export function AnalysisControls({ days, business, activeId, businesses }: { days: number; business: string; activeId: string | null; businesses: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [d, setD] = useState(String(days));
  const [b, setB] = useState(business);
  useEffect(() => {
    if (!activeId) return;
    const t = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(t);
  }, [activeId, router]);
  async function start(forceManual = false) {
    setBusy(true); setErr(null);
    const r = await send("/api/ads/analysis", { days: Number(d), business: b, forceManual });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    router.refresh();
  }
  async function cancel() {
    if (!activeId) return;
    setBusy(true);
    const r = await send("/api/ads/analysis", { cancel: activeId });
    setBusy(false);
    if (!r.ok) setErr(r.error); else router.refresh();
  }
  return (
    <div className="card mb-6 flex flex-wrap items-end gap-3 p-4">
      <label className="text-sm"><span className="mb-1 block text-muted">Период</span>
        <select className="input" value={d} onChange={(e) => setD(e.target.value)} aria-label="Период анализа">{[7, 30, 90].map((x) => <option key={x} value={x}>{x} дней</option>)}</select></label>
      {businesses.length > 1 && <label className="text-sm"><span className="mb-1 block text-muted">Бренд</span>
        <select className="input" value={b} onChange={(e) => setB(e.target.value)} aria-label="Бренд анализа"><option value="all">Все бренды</option>{businesses.map((x) => <option key={x} value={x}>{x === "polar" ? "Polar" : "HomeStory"}</option>)}</select></label>}
      {activeId ? <button className="btn" onClick={cancel} disabled={busy}>Отменить анализ</button> : <button className="btn btn-primary" onClick={() => start(false)} disabled={busy}>{busy ? "Запускаем…" : "Проанализировать"}</button>}
      {activeId && <span role="status" className="text-sm text-muted">Идёт анализ, страница обновится сама.</span>}
      {err && <span role="alert" className="text-sm text-bad-text">{err}</span>}
    </div>
  );
}
