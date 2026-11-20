"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { send } from "@/components/ads/api";

export type PostOpt = { id: string; business: "polar" | "homestory"; label: string };
type Meta = Record<string, { label: string; hint?: string }>;

export function ContentAbForm({ posts, businesses, changes, metrics }: { posts: PostOpt[]; businesses: ("polar" | "homestory")[]; changes: Meta; metrics: Meta }) {
  const router = useRouter();
  const [f, setF] = useState({ title: "", business: businesses[0], change: "hook", changeNote: "", metric: "save_rate", a: "", b: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const opts = posts.filter((p) => p.business === f.business);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setErr(null);
    const r = await send<{ item: { id: string } }>("/api/lab/content-ab", { title: f.title, business: f.business, change: f.change, changeNote: f.changeNote || undefined, metric: f.metric, postAId: f.a || null, postBId: f.b || null });
    setBusy(false);
    if (!r.ok) return setErr(r.error);
    setF({ ...f, title: "", changeNote: "", a: "", b: "" }); router.refresh();
  }
  const sel = (label: string, key: "a" | "b") => (
    <label className="text-sm"><span className="mb-1 block text-muted">{label}</span>
      <select className="input w-full" value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })}><option value="">Привяжу позже</option>{opts.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
  );
  return (
    <form onSubmit={submit} className="card mb-6 grid gap-3 p-4 sm:grid-cols-2">
      <label className="text-sm sm:col-span-2"><span className="mb-1 block text-muted">Название теста</span><input className="input w-full" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Крюк-вопрос против крюка-утверждения" required minLength={3} maxLength={200} /></label>
      {businesses.length > 1 && <label className="text-sm"><span className="mb-1 block text-muted">Бренд</span><select className="input w-full" value={f.business} onChange={(e) => setF({ ...f, business: e.target.value as "polar" | "homestory", a: "", b: "" })}>{businesses.map((b) => <option key={b} value={b}>{b === "polar" ? "Polar" : "HomeStory"}</option>)}</select></label>}
      <label className="text-sm"><span className="mb-1 block text-muted">Что меняется во втором посте (одно)</span><select className="input w-full" value={f.change} onChange={(e) => setF({ ...f, change: e.target.value })}>{Object.entries(changes).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></label>
      <label className="text-sm"><span className="mb-1 block text-muted">Уточнение (по желанию)</span><input className="input w-full" value={f.changeNote} onChange={(e) => setF({ ...f, changeNote: e.target.value })} maxLength={300} /></label>
      <label className="text-sm"><span className="mb-1 block text-muted">Метрика из статистики поста</span><select className="input w-full" value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })}>{Object.entries(metrics).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select><span className="mt-1 block text-xs text-muted">{metrics[f.metric]?.hint}</span></label>
      {sel("Пост A (как обычно)", "a")}{sel("Пост B (с изменением)", "b")}
      <div className="sm:col-span-2 flex flex-wrap items-center gap-3"><button className="btn btn-primary" disabled={busy}>{busy ? "Создаём…" : "Создать тест"}</button>{err && <span role="alert" className="text-sm text-bad-text">{err}</span>}<span className="text-xs text-muted">Итог считает код: нужен минимум охвата и 3 дня данных, иначе «пока неясно».</span></div>
    </form>
  );
}

export function AttachPost({ itemId, variant, posts, current }: { itemId: string; variant: "A" | "B"; posts: PostOpt[]; current: string | null }) {
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  return (<span className="inline-flex items-center gap-2"><select className="input" value={current ?? ""} aria-label={`Пост ${variant}`} onChange={async (e) => { setErr(null); const r = await send("/api/lab/content-ab", { attach: { itemId, variant, postId: e.target.value || null } }); if (!r.ok) setErr(r.error); else router.refresh(); }}><option value="">{`Пост ${variant}: не выбран`}</option>{posts.map((p) => <option key={p.id} value={p.id}>{`${variant}: ${p.label}`}</option>)}</select>{err && <span role="alert" className="text-xs text-bad-text">{err}</span>}</span>);
}
