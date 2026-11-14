"use client";
import { useState } from "react";

const ITEMS = [["insights", "Обновить Instagram"], ["ads", "Обновить рекламу"], ["bookings", "Обновить записи"], ["report", "Отчёт в Telegram"]] as const;

export function SyncButtons() {
  const [msg, setMsg] = useState<string | null>(null);
  async function run(name: string) {
    const r = await fetch(`/api/sync/${name}`, { method: "POST" });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? "Запущено — данные обновятся в течение минуты" : j.error ?? "Ошибка");
  }
  return (
    <div className="card flex flex-wrap items-center gap-2 p-4">
      <span className="mr-2 text-sm text-muted">Данные обновляются автоматически: записи — каждые 30 мин, Instagram — каждые 6 ч, реклама — ежедневно.</span>
      {ITEMS.map(([k, l]) => <button key={k} onClick={() => run(k)} className="btn-ghost py-2">{l}</button>)}
      {msg && <span className="text-sm font-bold text-primary">{msg}</span>}
    </div>
  );
}
