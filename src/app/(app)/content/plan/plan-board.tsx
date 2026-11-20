"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import clsx from "clsx";
import { api } from "@/lib/api-client";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { ConfirmDialog } from "@/components/ui/confirm";
import { FORMAT_LABEL, IDEA_STATUS_LABEL, addDaysYmd, mondayOf, labelYmd, type Biz } from "@/lib/content/d/pure";
import type { IdeaView } from "@/lib/content/d/ideas";

type Run = {
  run: { id: string; status: string; businesses: Biz[]; params: { from: string; days: number; weeks: number; trial: boolean; remainingWeeks: number }; result: { perBusiness?: Record<string, { mode: string; ideaIds: string[]; note?: string }> } | null; error: string | null };
  ideas: IdeaView[]; approvalId: string | null; approvalStatus: string | null;
};
type Readiness = { ready: boolean; missing: { key: string; label: string; hint: string }[] } | { score?: number; items?: unknown[] } & Record<string, unknown>;

const TONE: Record<string, StatusTone> = { new: "waiting", planned: "progress", in_work: "progress", done: "done", dropped: "muted" };
const BIZ_NAME: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const MODE_WORD: Record<string, string> = { ai: "Собрано ИИ", rotation: "По ротации (без ИИ)", manual: "Вручную" };
const WEEKDAY = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export function PlanBoard({ initialIdeas, businesses, today, aiReady, canWrite, canApprove }: { initialIdeas: IdeaView[]; businesses: Biz[]; today: string; aiReady: boolean; canWrite: boolean; canApprove: boolean }) {
  const toast = useToast();
  const [ideas, setIdeas] = useState(initialIdeas);
  const [biz, setBiz] = useState<Biz | "all">(businesses.length === 1 ? businesses[0] : "all");
  const [offset, setOffset] = useState(0);
  const [run, setRun] = useState<Run | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [buildOpen, setBuildOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [edit, setEdit] = useState<IdeaView | null>(null);
  const [confirmDel, setConfirmDel] = useState<IdeaView | null>(null);
  const [readiness, setReadiness] = useState<Record<string, Readiness>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const monday = addDaysYmd(mondayOf(today), offset * 7);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysYmd(monday, i)), [monday]);
  const visible = useMemo(() => ideas.filter((i) => (biz === "all" || i.business === biz || i.business === null) && i.status !== "dropped"), [ideas, biz]);
  const undated = visible.filter((i) => !i.date && i.status !== "done");
  const dropped = ideas.filter((i) => i.status === "dropped" && (biz === "all" || i.business === biz)).slice(0, 12);

  const reload = useCallback(async () => {
    const r = await api<{ ideas: IdeaView[] }>("/api/content/plan");
    setIdeas(r.ideas);
  }, []);
  const poll = useCallback(async () => {
    try {
      const r = await api<{ run: Run | null }>("/api/content/plan?run=open");
      setRun(r.run);
      if (r.run && (r.run.run.status === "queued" || r.run.run.status === "running")) timer.current = setTimeout(poll, 2500);
      else if (r.run) await reload();
    } catch { /* the banner just stays as it was */ }
  }, [reload]);
  useEffect(() => { void poll(); return () => { if (timer.current) clearTimeout(timer.current); }; }, [poll]);
  useEffect(() => {
    if (!canWrite) return; // review-5b: readiness is a write-side check (403 for a viewer)
    for (const b of businesses) api<{ readiness: Readiness }>("/api/content/plan", { method: "POST", body: { action: "readiness", business: b } }).then((r) => setReadiness((x) => ({ ...x, [b]: r.readiness }))).catch(() => {});
  }, [businesses, canWrite]);

  async function act<T>(key: string, body: Record<string, unknown>, ok?: string): Promise<T | null> {
    setBusy(key);
    try { const r = await api<T>("/api/content/plan", { method: "POST", body }); if (ok) toast.ok(ok); await reload(); return r; }
    catch (e) { toast.error(e); return null; } finally { setBusy(null); }
  }
  async function decide(decision: "approve" | "reject") {
    if (!run?.approvalId) return;
    setBusy("decide");
    try {
      await api(`/api/approvals/${run.approvalId}/decide`, { method: "POST", body: { decision } });
      toast.ok(decision === "approve" ? "План утверждён: идеи в плане, черновики созданы" : "План отклонён");
      await reload(); await poll();
    } catch (e) { toast.error(e); } finally { setBusy(null); }
  }

  const building = run && (run.run.status === "queued" || run.run.status === "running");
  const waiting = run && run.run.status === "done" && run.approvalStatus === "pending";
  const businessesInRun = run?.run.businesses ?? [];

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {businesses.length > 1 && (
            <div role="tablist" aria-label="Бизнес" className="flex gap-1">
              {(["all", ...businesses] as const).map((b) => (
                <button key={b} role="tab" aria-selected={biz === b} onClick={() => setBiz(b)} className={clsx("chip-btn rounded-full border px-3 py-1 text-sm font-semibold", biz === b ? "border-primary bg-primary/10 text-primary" : "border-line text-muted hover:text-ink")}>{b === "all" ? "Оба бизнеса" : BIZ_NAME[b]}</button>
              ))}
            </div>
          )}
          <button className="btn-ghost px-3" onClick={() => setOffset((o) => o - 1)} aria-label="Прошлая неделя">←</button>
          <span className="text-sm font-bold">{labelYmd(monday)} — {labelYmd(addDaysYmd(monday, 6))}</span>
          <button className="btn-ghost px-3" onClick={() => setOffset((o) => o + 1)} aria-label="Следующая неделя">→</button>
          {offset !== 0 && <button className="btn-quiet" onClick={() => setOffset(0)}>Сегодня</button>}
        </div>
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost px-3" onClick={() => setAddOpen(true)}>Добавить идею</button>
            <button className="btn-primary px-3" onClick={() => setBuildOpen(true)} disabled={!!building}>Собрать неделю</button>
          </div>
        )}
      </header>

      {Object.entries(readiness).some(([b, r]) => (biz === "all" || biz === b) && (r as { missing?: unknown[] }).missing?.length) && (
        <div className="card flex flex-wrap items-start gap-3 border-warn/40 bg-warn/5 p-3 text-sm">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">Бренд заполнен не полностью — план будет общим</p>
            {Object.entries(readiness).filter(([b]) => biz === "all" || biz === b).map(([b, r]) => {
              const miss = (r as { missing?: { label: string }[] }).missing ?? [];
              return miss.length ? <p key={b} className="text-muted">{BIZ_NAME[b]}: {miss.map((m) => m.label).join(", ")}</p> : null;
            })}
          </div>
          <Link href="/content/knowledge" className="btn-ghost px-3">Заполнить бренд</Link>
        </div>
      )}

      {building && (
        <div className="card flex items-center gap-3 p-3 text-sm" role="status">
          <span className="h-2 w-2 animate-pulse rounded-full bg-ink-2" />
          Собираем неделю: {businessesInRun.map((b) => BIZ_NAME[b]).join(", ")}. Можно уйти со страницы — результат появится здесь и в «Решениях».
        </div>
      )}
      {run?.run.status === "failed" && <div className="card border-bad/40 p-3 text-sm text-bad-text" role="alert">{run.run.error ?? "Не удалось собрать план."} <button className="btn-quiet" onClick={() => setBuildOpen(true)}>Повторить</button></div>}
      {waiting && run && (
        <div className="card space-y-3 border-primary/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="h2">План готов к утверждению{run.run.params.trial ? " (пробная неделя)" : ""}</p>
            <div className="flex flex-wrap gap-2">
              {canApprove ? <>
                <button className="btn-primary px-3" disabled={busy === "decide"} onClick={() => decide("approve")}>Утвердить план</button>
                <button className="btn-ghost px-3" disabled={busy === "decide"} onClick={() => decide("reject")}>Отклонить</button>
              </> : <Link href="/decisions?kind=content.plan" className="btn-ghost px-3">Открыть в «Решениях»</Link>}
            </div>
          </div>
          <ul className="space-y-1 text-sm text-muted">
            {Object.entries(run.run.result?.perBusiness ?? {}).map(([b, v]) => <li key={b}>{BIZ_NAME[b]}: {v.ideaIds.length} идей · {MODE_WORD[v.mode] ?? v.mode}{v.note ? ` — ${v.note}` : ""}</li>)}
          </ul>
          <p className="text-xs text-muted">После «Утвердить» идеи станут «В плане», для каждой создастся черновик. Ничего не публикуется и не отправляется. Серые карточки ниже — предложение, его можно править до решения.</p>
          {run.run.params.trial && run.run.params.remainingWeeks > 0 && <p className="text-xs text-muted">Если пробная неделя подойдёт, соберём остальные: ещё {run.run.params.remainingWeeks}.</p>}
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-7">
        {days.map((d, i) => {
          const items = visible.filter((x) => x.date === d).sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
          return (
            <div key={d} className={clsx("card min-h-32 p-2.5", d === today && "border-primary")}
              onDragOver={(e) => canWrite && e.preventDefault()}
              onDrop={(e) => { const id = e.dataTransfer.getData("text/idea"); if (id && canWrite) void act("move", { action: "move", id, date: d }, "Перенесено"); }}>
              <div className="mb-2 flex items-baseline justify-between px-1">
                <span className="text-xs font-bold uppercase text-muted">{WEEKDAY[i]}</span>
                <span className={clsx("num text-sm", d === today && "text-primary")}>{Number(d.slice(8))}</span>
              </div>
              <div className="space-y-1.5">
                {items.map((it) => <IdeaCard key={it.id} it={it} onOpen={() => setEdit(it)} draggable={canWrite} />)}
                {!items.length && <p className="px-1 text-xs text-muted/70">—</p>}
              </div>
            </div>
          );
        })}
      </div>

      <section className="space-y-2">
        <h2 className="h2">Идеи без даты</h2>
        {undated.length ? (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{undated.map((it) => <IdeaCard key={it.id} it={it} onOpen={() => setEdit(it)} draggable={canWrite} wide />)}</div>
        ) : <EmptyState bare type="first" title="Идей без даты нет" text={canWrite ? "Нажмите «Собрать неделю» или «Добавить идею». Без ключа ИИ план соберётся по ротации рубрик." : undefined} />}
      </section>

      {dropped.length > 0 && (
        <details className="card p-3">
          <summary className="cursor-pointer text-sm font-semibold">Убранные идеи ({dropped.length})</summary>
          <ul className="mt-2 space-y-1">
            {dropped.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-sm"><span className="truncate text-muted">{d.title}</span>
                {canWrite && <span className="flex shrink-0 gap-1"><button className="btn-quiet" onClick={() => act("restore", { action: "restore", id: d.id }, "Идея вернулась")}>Вернуть</button>{!d.postId && <button className="btn-quiet text-bad-text" onClick={() => setConfirmDel(d)}>Удалить</button>}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}

      {buildOpen && <BuildDialog businesses={biz === "all" ? businesses : [biz]} all={businesses} aiReady={aiReady} onClose={() => setBuildOpen(false)} onStarted={(r) => { setRun(r); setBuildOpen(false); timer.current = setTimeout(poll, 1500); }} />}
      {addOpen && <AddDialog businesses={businesses} defaultBiz={biz === "all" ? businesses[0] : biz} onClose={() => setAddOpen(false)} onSave={async (b) => { const r = await act("create", { action: "create", ...b }, "Идея добавлена"); if (r) setAddOpen(false); }} />}
      {edit && <IdeaDialog it={edit} canWrite={canWrite} busy={busy} onClose={() => setEdit(null)}
        onAct={async (body, ok) => { const r = await act<{ postId?: string; labItemId?: string; idea?: IdeaView; note?: string }>(String(body.action), { ...body, id: edit.id }, ok); if (r) setEdit(null); return r; }} />}
      <ConfirmDialog open={!!confirmDel} onClose={() => setConfirmDel(null)} danger title="Удалить идею насовсем?" description={confirmDel?.title} confirmLabel="Удалить" busy={busy === "delete"}
        onConfirm={async () => { if (confirmDel) { await act("delete", { action: "delete", id: confirmDel.id }, "Удалено"); setConfirmDel(null); } }} />
    </div>
  );
}

function IdeaCard({ it, onOpen, draggable, wide }: { it: IdeaView; onOpen: () => void; draggable?: boolean; wide?: boolean }) {
  return (
    <button type="button" onClick={onOpen} draggable={draggable} onDragStart={(e) => e.dataTransfer.setData("text/idea", it.id)}
      className={clsx("w-full rounded-lg border px-2 py-1.5 text-left text-xs hover:border-primary", it.status === "new" ? "border-dashed border-line bg-stone-2/60" : "border-line bg-white", wide && "text-sm")}>
      <span className="flex flex-wrap items-center gap-x-1.5 text-muted"><span className="num font-bold">{it.time ?? ""}</span><span>{FORMAT_LABEL[it.format]}</span>{it.business && <span className="ml-auto">{BIZ_NAME[it.business]}</span>}</span>
      <span className="mt-0.5 block font-semibold leading-snug text-ink">{it.title}</span>
      <span className="mt-1 flex flex-wrap items-center gap-1"><StatusPill tone={TONE[it.status] ?? "neutral"}>{IDEA_STATUS_LABEL[it.status]}</StatusPill>{it.postId && <span className="text-ink-2">черновик</span>}</span>
    </button>
  );
}

function BuildDialog({ businesses, all, aiReady, onClose, onStarted }: { businesses: Biz[]; all: Biz[]; aiReady: boolean; onClose: () => void; onStarted: (r: Run) => void }) {
  const toast = useToast();
  const [sel, setSel] = useState<Biz[]>(businesses);
  const [weeks, setWeeks] = useState(2);
  const [trial, setTrial] = useState(true);
  const [goal, setGoal] = useState("");
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { const r = await api<{ run: Run }>("/api/content/plan", { method: "POST", body: { action: "build", businesses: sel, weeks, trial: trial && weeks > 1, goal: goal || undefined } }); onStarted(r.run); }
    catch (e) { toast.error(e); setBusy(false); }
  }
  return (
    <Dialog open onClose={onClose} title="Собрать неделю" description={aiReady ? "ИИ предложит темы по рубрикам. Ничего не публикуется: сначала карточка в «Решениях»." : "Ключа ИИ нет: план соберётся по ротации рубрик, а тексты вы допишете сами."}
      footer={<><button className="btn-quiet min-h-[44px]" onClick={onClose}>Отмена</button><button className="btn-primary min-h-[44px]" disabled={busy || !sel.length} onClick={go}>{busy ? "…" : "Собрать"}</button></>}>
      <div className="space-y-4 text-sm">
        {all.length > 1 && (
          <fieldset className="flex gap-3"><legend className="mb-1 font-semibold">Для кого</legend>
            {all.map((b) => <label key={b} className="flex items-center gap-1.5"><input type="checkbox" checked={sel.includes(b)} onChange={(e) => setSel((s) => e.target.checked ? [...s, b] : s.filter((x) => x !== b))} />{BIZ_NAME[b]}</label>)}
          </fieldset>
        )}
        <label className="block"><span className="mb-1 block font-semibold">На сколько недель</span>
          <select className="input" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
        {weeks > 1 && <label className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" checked={trial} onChange={(e) => setTrial(e.target.checked)} /><span>Сначала пробная неделя, остальные — после вашего «подходит»</span></label>}
        <label className="block"><span className="mb-1 block font-semibold">Цель недели (необязательно)</span>
          <input className="input" maxLength={400} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder="Например: заполнить будни" /></label>
      </div>
    </Dialog>
  );
}

function AddDialog({ businesses, defaultBiz, onClose, onSave }: { businesses: Biz[]; defaultBiz: Biz; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<void> }) {
  const [title, setTitle] = useState(""), [business, setBusiness] = useState<Biz>(defaultBiz), [format, setFormat] = useState("carousel"), [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onClose={onClose} title="Новая идея" footer={<><button className="btn-quiet min-h-[44px]" onClick={onClose}>Отмена</button>
      <button className="btn-primary min-h-[44px]" disabled={busy || !title.trim()} onClick={async () => { setBusy(true); await onSave({ title, business, format, date: date || null }); setBusy(false); }}>Добавить</button></>}>
      <div className="space-y-3 text-sm">
        <label className="block"><span className="mb-1 block font-semibold">Тема одной строкой</span><input className="input" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        {businesses.length > 1 && <label className="block"><span className="mb-1 block font-semibold">Бизнес</span><select className="input" value={business} onChange={(e) => setBusiness(e.target.value as Biz)}>{businesses.map((b) => <option key={b} value={b}>{BIZ_NAME[b]}</option>)}</select></label>}
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className="mb-1 block font-semibold">Формат</span><select className="input" value={format} onChange={(e) => setFormat(e.target.value)}>{Object.entries(FORMAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label className="block"><span className="mb-1 block font-semibold">День</span><input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></label>
        </div>
      </div>
    </Dialog>
  );
}

function IdeaDialog({ it, canWrite, busy, onClose, onAct }: { it: IdeaView; canWrite: boolean; busy: string | null; onClose: () => void; onAct: (body: Record<string, unknown>, ok?: string) => Promise<unknown> }) {
  const [title, setTitle] = useState(it.title), [hook, setHook] = useState(it.hook), [date, setDate] = useState(it.date ?? ""), [request, setRequest] = useState("");
  const used = it.status === "in_work" || it.status === "done";
  const dirty = title !== it.title || hook !== it.hook || date !== (it.date ?? "");
  return (
    <Dialog open onClose={onClose} title={`${FORMAT_LABEL[it.format]} · ${IDEA_STATUS_LABEL[it.status]}`} size="lg"
      footer={canWrite ? <>
        <button className="btn-quiet min-h-[44px]" onClick={onClose}>Закрыть</button>
        {dirty && <button className="btn-primary min-h-[44px]" disabled={!!busy} onClick={() => onAct({ action: "update", title, hook, date: date || null }, "Сохранено")}>Сохранить</button>}
      </> : <button className="btn-quiet min-h-[44px]" onClick={onClose}>Закрыть</button>}>
      <div className="space-y-3 text-sm">
        <label className="block"><span className="mb-1 block font-semibold">Тема</span><input className="input" value={title} maxLength={200} disabled={!canWrite || used} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="block"><span className="mb-1 block font-semibold">Первая фраза</span><textarea className="input min-h-20" value={hook} maxLength={600} disabled={!canWrite || used} onChange={(e) => setHook(e.target.value)} /></label>
        <label className="block"><span className="mb-1 block font-semibold">День</span><input type="date" className="input" value={date} disabled={!canWrite || used} onChange={(e) => setDate(e.target.value)} /></label>
        {it.reason && <p className="text-xs text-muted">Почему: {it.reason}</p>}
        {canWrite && (
          <div className="space-y-2 border-t border-line pt-3">
            <div className="flex flex-wrap gap-2">
              {it.postId ? <Link className="btn-ghost px-3" href={`/content/posts/${it.postId}`}>Открыть черновик</Link> : <button className="btn-primary px-3" disabled={!!busy || !it.business} onClick={() => onAct({ action: "draft" }, "Черновик создан")}>В черновик</button>}
              <button className="btn-ghost px-3" disabled={!!busy} onClick={() => onAct({ action: "lab" }, it.labItemId ? "Уже в Лаборатории" : "Идея передана в Лабораторию")}>{it.labItemId ? "В Лаборатории" : "В Лабораторию"}</button>
              {it.status === "dropped" ? <button className="btn-ghost px-3" onClick={() => onAct({ action: "restore" }, "Идея вернулась")}>Вернуть</button> : !used && <button className="btn-danger px-3" onClick={() => onAct({ action: "drop" }, "Идея убрана")}>Убрать</button>}
            </div>
            {!used && (
              <div className="flex gap-2">
                <input className="input" placeholder="Что хотите вместо этого (необязательно)" maxLength={300} value={request} onChange={(e) => setRequest(e.target.value)} />
                <button className="btn-ghost shrink-0 px-3" disabled={!!busy} onClick={() => onAct({ action: "replace", request }, "Идея заменена")}>Заменить</button>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
