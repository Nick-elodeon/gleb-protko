"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { DateTimeField } from "@/components/ui/date-time-field";
import { toRigaLocalInput, rigaLocalToIso } from "@/components/ui/datetime";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";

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

  const toast = useToast();
  const [confirmDel, setConfirmDel] = useState<H | null>(null);
  async function patch(id: string, p: Partial<H>) {
    const before = items;
    setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));
    try { await api("/api/hypotheses", { method: "PATCH", body: { id, ...p } }); router.refresh(); }
    catch (e) { setItems(before); toast.error(e, "Не удалось сохранить карточку"); }
  }
  async function create(status: H["status"]) {
    try {
      const h = await api<H>("/api/hypotheses", { method: "POST", body: { title: "Новая карточка", status } });
      setItems((xs) => [h, ...xs]); setOpen(h);
    } catch (e) { toast.error(e, "Не удалось создать карточку"); }
  }
  async function remove(id: string) {
    try { await api(`/api/hypotheses?id=${id}`, { method: "DELETE" }); setItems((xs) => xs.filter((x) => x.id !== id)); setOpen(null); setConfirmDel(null); toast.ok("Карточка удалена"); }
    catch (e) { toast.error(e, "Не удалось удалить карточку"); }
  }
  const dateIso = (d: string | null) => (d ? rigaLocalToIso(`${d}T00:00`) : null);
  const isoDate = (iso: string | null) => (iso ? toRigaLocalInput(iso).slice(0, 10) : null);

  return (
    <>
      <div className="flex gap-3 overflow-x-auto pb-2">
        {COLS.map((c) => (
          <div key={c.id} onDragOver={(e) => e.preventDefault()} onDrop={() => drag && patch(drag, { status: c.id })}
            className="w-64 shrink-0 rounded-xl bg-white/60 p-2 ring-1 ring-line">
            <div className="mb-2 flex items-center justify-between px-1.5">
              <div><div className="text-sm font-bold">{c.title}</div><div className="text-[11px] text-muted">{c.hint}</div></div>
              <button onClick={() => create(c.id)} className="h-7 w-7 rounded-lg bg-stone-2 text-lg font-bold text-primary" aria-label={`Добавить в «${c.title}»`}>+</button>
            </div>
            <div className="space-y-2">
              {items.filter((h) => h.status === c.id).map((h) => (
                <button key={h.id} draggable onDragStart={() => setDrag(h.id)} onDragEnd={() => setDrag(null)} onClick={() => setOpen(h)}
                  className={clsx("card block w-full p-3 text-left text-sm transition hover:border-primary/40", c.id === "testing" && "border-l-4 border-l-primary")}>
                  <div className="font-bold">{h.title}</div>
                  {h.ifThen && <p className="mt-1 line-clamp-3 text-xs text-muted">{h.ifThen}</p>}
                  <div className="mt-2 flex flex-wrap gap-1">
                    {h.metric && <span className="chip bg-stone-2 text-[10px] text-ink">{h.metric}</span>}
                    {h.endsOn && <span className="chip bg-stone-2 text-[10px] text-ink">до {h.endsOn}</span>}
                    {h.decision && <span className="chip bg-ok/10 text-[10px] text-ok">{DECISION[h.decision] ?? h.decision}</span>}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>

      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.title || "Карточка"} size="lg"
        footer={open && <><button type="button" onClick={() => setConfirmDel(open)} className="btn-danger mr-auto">Удалить</button><button type="button" className="btn-ghost" onClick={() => setOpen(null)}>Закрыть</button><button type="submit" form="lab-form" className="btn-primary">Сохранить</button></>}>
        {open && (
          <form id="lab-form" onSubmit={(e) => { e.preventDefault(); const { id, ...rest } = open; void patch(id, rest); setOpen(null); }} className="space-y-3">
            <div><label className="label" htmlFor="lab-title">Название</label><input id="lab-title" value={open.title} onChange={(e) => setOpen({ ...open, title: e.target.value })} className="input font-semibold" maxLength={200} /></div>
            <div><label className="label" htmlFor="lab-if">Если… то…</label><textarea id="lab-if" value={open.ifThen} onChange={(e) => setOpen({ ...open, ifThen: e.target.value })} rows={3} className="input" placeholder="Если публиковать 2 Reels «первый раз» в неделю, то первых визитов станет больше" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label" htmlFor="lab-metric">Метрика</label><input id="lab-metric" value={open.metric} onChange={(e) => setOpen({ ...open, metric: e.target.value })} className="input" /></div>
              <div><label className="label" htmlFor="lab-target">Цель</label><input id="lab-target" value={open.target} onChange={(e) => setOpen({ ...open, target: e.target.value })} className="input" /></div>
              <DateTimeField dateOnly label="Старт" value={dateIso(open.startsOn)} onChange={(v) => setOpen({ ...open, startsOn: isoDate(v) })} hint={false} />
              <DateTimeField dateOnly label="Финиш" value={dateIso(open.endsOn)} onChange={(v) => setOpen({ ...open, endsOn: isoDate(v) })} hint={false} />
              <div><label className="label" htmlFor="lab-budget">Бюджет</label><input id="lab-budget" value={open.budget} onChange={(e) => setOpen({ ...open, budget: e.target.value })} className="input" /></div>
              <div><label className="label" htmlFor="lab-owner">Владелец</label><input id="lab-owner" value={open.owner} onChange={(e) => setOpen({ ...open, owner: e.target.value })} className="input" /></div>
            </div>
            <div><label className="label" htmlFor="lab-result">Результат</label><textarea id="lab-result" value={open.result} onChange={(e) => setOpen({ ...open, result: e.target.value })} rows={2} className="input" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="label" htmlFor="lab-dec">Решение</label>
                <select id="lab-dec" value={open.decision} onChange={(e) => setOpen({ ...open, decision: e.target.value })} className="input">
                  <option value="">—</option><option value="scale">Масштабировать</option><option value="iterate">Доработать</option><option value="kill">Закрыть</option>
                </select></div>
              <div><label className="label" htmlFor="lab-col">Колонка</label>
                <select id="lab-col" value={open.status} onChange={(e) => setOpen({ ...open, status: e.target.value as H["status"] })} className="input">
                  {COLS.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </select></div>
            </div>
          </form>
        )}
      </Dialog>
      <Dialog open={!!confirmDel} onClose={() => setConfirmDel(null)} title="Удалить карточку?" description={`«${confirmDel?.title ?? ""}» будет удалена без возможности восстановления.`}
        footer={<><button type="button" className="btn-ghost" onClick={() => setConfirmDel(null)}>Не удалять</button><button type="button" className="btn-danger" onClick={() => confirmDel && void remove(confirmDel.id)}>Удалить</button></>}>
        {null}
      </Dialog>
    </>
  );
}
