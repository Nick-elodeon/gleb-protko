"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";

type H = { id: string; title: string; ifThen: string; metric: string; target: string; budget: string; status: "idea" | "hypothesis" | "testing" | "result" | "decided"; startsOn: string | null; endsOn: string | null; result: string; decision: string; owner: string };

const COLS: { id: H["status"]; title: string; hint: string }[] = [
  { id: "idea", title: "Идеи", hint: "сырые мысли" },
  { id: "hypothesis", title: "Гипотезы", hint: "Если…, то…, метрика" },
  { id: "testing", title: "В тесте", hint: "срок · бюджет · владелец" },
  { id: "result", title: "Результат", hint: "цифры и вывод" },
  { id: "decided", title: "Решение", hint: "масштаб / доработать / закрыть" },
];
const DECISION: Record<string, string> = { scale: "Масштабировать", iterate: "Доработать", kill: "Закрыть" };

export function Board({ initial }: { initial: H[] }) {
  const router = useRouter();
  const [items, setItems] = useState(initial);
  const [open, setOpen] = useState<H | null>(null);
  const [drag, setDrag] = useState<string | null>(null);

  async function patch(id: string, p: Partial<H>) {
    setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
    await fetch("/api/hypotheses", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...p }) });
    router.refresh();
  }
  async function create(status: H["status"]) {
    const r = await fetch("/api/hypotheses", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Новая карточка", status }) });
    const h = await r.json();
    setItems((xs) => [h, ...xs]); setOpen(h);
  }
  async function remove(id: string) {
    setItems((xs) => xs.filter((x) => x.id !== id)); setOpen(null);
    await fetch(`/api/hypotheses?id=${id}`, { method: "DELETE" });
  }

  return (
    <>
      <div className="flex gap-3 overflow-x-auto pb-2">
        {COLS.map((c) => (
          <div key={c.id} onDragOver={(e) => e.preventDefault()} onDrop={() => drag && patch(drag, { status: c.id })}
            className="w-64 shrink-0 rounded-xl bg-white/60 p-2 ring-1 ring-line">
            <div className="mb-2 flex items-center justify-between px-1.5">
              <div><div className="text-sm font-bold">{c.title}</div><div className="text-[11px] text-muted">{c.hint}</div></div>
              <button onClick={() => create(c.id)} className="h-7 w-7 rounded-lg bg-frost text-lg font-bold text-primary" aria-label={`Добавить в «${c.title}»`}>+</button>
            </div>
            <div className="space-y-2">
              {items.filter((h) => h.status === c.id).map((h) => (
                <button key={h.id} draggable onDragStart={() => setDrag(h.id)} onDragEnd={() => setDrag(null)} onClick={() => setOpen(h)}
                  className={clsx("card block w-full p-3 text-left text-sm transition hover:border-primary/40", c.id === "testing" && "border-l-4 border-l-primary")}>
                  <div className="font-bold">{h.title}</div>
                  {h.ifThen && <p className="mt-1 line-clamp-3 text-xs text-muted">{h.ifThen}</p>}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {h.metric && <span className="chip bg-frost text-[10px] text-fjord">{h.metric}</span>}
                    {h.endsOn && <span className="chip bg-frost text-[10px] text-fjord">до {h.endsOn}</span>}
                    {h.decision && <span className="chip bg-emerald-50 text-[10px] text-ok">{DECISION[h.decision] ?? h.decision}</span>}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-0 sm:items-center sm:p-4" onClick={() => setOpen(null)}>
          <form onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); const { id, ...rest } = open; patch(id, rest); setOpen(null); }}
            className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <input value={open.title} onChange={(e) => setOpen({ ...open, title: e.target.value })} className="input font-bold" />
            <div><label className="label">Если… то…</label><textarea value={open.ifThen} onChange={(e) => setOpen({ ...open, ifThen: e.target.value })} rows={3} className="input" placeholder="Если публиковать 2 Reels «первый раз» в неделю, то первых визитов станет больше" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label">Метрика</label><input value={open.metric} onChange={(e) => setOpen({ ...open, metric: e.target.value })} className="input" /></div>
              <div><label className="label">Цель</label><input value={open.target} onChange={(e) => setOpen({ ...open, target: e.target.value })} className="input" /></div>
              <div><label className="label">Старт</label><input type="date" value={open.startsOn ?? ""} onChange={(e) => setOpen({ ...open, startsOn: e.target.value })} className="input" /></div>
              <div><label className="label">Финиш</label><input type="date" value={open.endsOn ?? ""} onChange={(e) => setOpen({ ...open, endsOn: e.target.value })} className="input" /></div>
              <div><label className="label">Бюджет</label><input value={open.budget} onChange={(e) => setOpen({ ...open, budget: e.target.value })} className="input" /></div>
              <div><label className="label">Владелец</label><input value={open.owner} onChange={(e) => setOpen({ ...open, owner: e.target.value })} className="input" /></div>
            </div>
            <div><label className="label">Результат</label><textarea value={open.result} onChange={(e) => setOpen({ ...open, result: e.target.value })} rows={2} className="input" /></div>
            <div><label className="label">Решение</label>
              <select value={open.decision} onChange={(e) => setOpen({ ...open, decision: e.target.value })} className="input">
                <option value="">—</option><option value="scale">Масштабировать</option><option value="iterate">Доработать</option><option value="kill">Закрыть</option>
              </select>
            </div>
            <div><label className="label">Колонка</label>
              <select value={open.status} onChange={(e) => setOpen({ ...open, status: e.target.value as H["status"] })} className="input">
                {COLS.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            </div>
            <div className="flex gap-2 pt-2"><button className="btn-primary flex-1">Сохранить</button><button type="button" onClick={() => remove(open.id)} className="btn-danger">Удалить</button></div>
          </form>
        </div>
      )}
    </>
  );
}
