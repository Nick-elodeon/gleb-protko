"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { send } from "./api";
import { DateInput } from "@/components/ui/date-input";

const CATS: Record<string, string> = { budget: "Бюджет", creative: "Креатив", audience: "Аудитория", placement: "Плейсмент", bid: "Ставка", schedule: "Расписание", status: "Включили или выключили", other: "Другое" };

/** «Что вы поменяли в кабинете Meta»: мы ничего не меняем в кабинете, только записываем и потом сравниваем до/после. */
export function ActivityForm({ businesses }: { businesses: ("polar" | "homestory")[] }) {
  const router = useRouter();
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ category: "budget", occurredAt: today, objectName: "", what: "", business: businesses.length === 1 ? businesses[0] : "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    const r = await send("/api/ads/activity", { category: f.category, occurredAt: f.occurredAt, objectType: "campaign", objectName: f.objectName || undefined, what: f.what, business: f.business || null });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setF({ ...f, what: "", objectName: "" }); router.refresh();
  }
  return (
    <form onSubmit={submit} className="card mb-6 grid gap-3 p-4 sm:grid-cols-2">
      <label className="text-sm"><span className="mb-1 block text-muted">Что изменили</span><select className="input w-full" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(CATS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="text-sm"><span className="mb-1 block text-muted">Когда</span><DateInput className="input w-full" value={f.occurredAt} max={today} onChange={(e) => setF({ ...f, occurredAt: e.target.value })} /></label>
      <label className="text-sm"><span className="mb-1 block text-muted">Кампания (название)</span><input className="input w-full" value={f.objectName} onChange={(e) => setF({ ...f, objectName: e.target.value })} placeholder="Например, Весенний набор" /></label>
      {businesses.length > 1 && <label className="text-sm"><span className="mb-1 block text-muted">Бренд</span><select className="input w-full" value={f.business} onChange={(e) => setF({ ...f, business: e.target.value })}><option value="">Не указан</option>{businesses.map((b) => <option key={b} value={b}>{b === "polar" ? "Polar" : "HomeStory"}</option>)}</select></label>}
      <label className="text-sm sm:col-span-2"><span className="mb-1 block text-muted">Коротко: что именно</span><input className="input w-full" value={f.what} onChange={(e) => setF({ ...f, what: e.target.value })} placeholder="Бюджет с 10 до 15 € в день" required minLength={3} maxLength={300} /></label>
      <div className="sm:col-span-2 flex items-center gap-3"><button className="btn btn-primary" disabled={busy}>{busy ? "Сохраняем…" : "Записать действие"}</button>{err && <span role="alert" className="text-sm text-bad-text">{err}</span>}</div>
    </form>
  );
}

export function BacktestButton({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (<span><button className="btn" disabled={busy} onClick={async () => { setBusy(true); setErr(null); const r = await send("/api/ads/activity", { backtest: id }); setBusy(false); if (!r.ok) setErr(r.error); else router.refresh(); }}>{busy ? "Считаем…" : "Сравнить до и после"}</button>{err && <span role="alert" className="ml-2 text-sm text-bad-text">{err}</span>}</span>);
}

export function LessonButton({ backtestId }: { backtestId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  return (<span><button className="btn" disabled={busy} onClick={async () => { setBusy(true); const r = await send("/api/ads/lessons", { backtestId }); setBusy(false); setMsg(r.ok ? "Отправлено на согласование." : r.error); if (r.ok) router.refresh(); }}>Предложить как урок</button>{msg && <span role="status" className="ml-2 text-sm text-muted">{msg}</span>}</span>);
}

export function AssignCampaign({ campaignId, businesses }: { campaignId: string; businesses: ("polar" | "homestory")[] }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  return (<span className="inline-flex items-center gap-2"><select className="input" defaultValue="" aria-label="Привязать кампанию к бренду" onChange={async (e) => { if (!e.target.value) return; const r = await send("/api/ads/assign", { campaignId, business: e.target.value }); if (!r.ok) setErr(r.error); else router.refresh(); }}><option value="">Привязать к бренду…</option>{businesses.map((b) => <option key={b} value={b}>{b === "polar" ? "Polar" : "HomeStory"}</option>)}</select>{err && <span role="alert" className="text-xs text-bad-text">{err}</span>}</span>);
}
