"use client";
import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Sheet, useSheetParam } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { BOARD_COLUMNS, type BoardColumn } from "@/lib/lab/types";
import type { Board, BoardCard, LearningCard } from "@/lib/lab/board";
import { VerdictChip } from "./metric-verdict";
import { IdeaPanel } from "./idea-panel";
import { Learnings } from "./learnings";

type Move = { applied: boolean };
const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };

/** Where a drop leads: the machine (SPEC §4.7) decides, the server answers with the reason when it is not allowed. */
function targetOf(c: BoardCard, col: BoardColumn): "plan" | "running" | "result" | "decision" | "closed" | null {
  if (col === "hypotheses") return "plan";
  if (col === "running") return "running";
  if (col === "result") return "result";
  if (col === "decisions") return c.step === "decision" ? "closed" : "decision";
  return null;
}

function CardView({ c, onOpen, drag }: { c: BoardCard; onOpen: () => void; drag: (id: string | null) => void }) {
  const href = c.kind === "idea" ? undefined : `/lab/${c.code}`;
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="num text-[11px] text-muted">{c.code}</span>
        <span className="flex items-center gap-1">
          {c.ai && <span title="Предложено ИИ" className="text-ai" aria-label="Предложено ИИ">✦</span>}
          {c.business && <span className="chip bg-stone-2 text-muted">{BIZ[c.business]}</span>}
        </span>
      </div>
      <div className="mt-0.5 text-[14px] font-semibold leading-snug text-ink">{c.title}</div>
      {c.progress && (
        <div className="mt-1.5">
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken" role="progressbar" aria-valuemin={0} aria-valuemax={c.progress.of} aria-valuenow={c.progress.day}>
            <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((c.progress.day / c.progress.of) * 100)}%` }} />
          </div>
          <div className="num mt-0.5 text-[11px] text-muted">{c.progress.day} из {c.progress.of} дн</div>
        </div>
      )}
      {c.verdictLine && <div className="mt-1.5 text-[12px] leading-snug"><VerdictChip verdict={c.verdict ?? "unclear"} word={c.verdictLine.word} /><span className="ml-1.5 text-muted">{c.verdictLine.reason}</span></div>}
      {!c.verdictLine && c.snippet && <p className="mt-1 line-clamp-2 text-[12px] text-muted">{c.snippet}</p>}
      {c.note && <div className={clsx("mt-1.5 inline-block rounded-md px-1.5 py-0.5 text-[11px] font-semibold", c.noteKind === "approval" ? "bg-warn/10 text-warn" : c.noteKind === "step" ? "bg-ai-soft text-ai" : "bg-stone-2 text-muted")}>{c.note}</div>}
    </>
  );
  const cls = "block w-full rounded-lg border border-line bg-white p-2.5 text-left shadow-sm transition-colors hover:border-primary/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
  return (
    <div draggable onDragStart={(e) => { e.dataTransfer.setData("text/plain", c.id); drag(c.id); }} onDragEnd={() => drag(null)} data-lab-card={c.code}>
      {href ? <Link href={href} className={cls}>{body}</Link> : <button type="button" onClick={onOpen} className={cls}>{body}</button>}
    </div>
  );
}

export function LabBoard({ board, learnings, view, q, business, canWrite }: { board: Board; learnings: LearningCard[]; view: "cycle" | "knowledge"; q: string; business: string; canWrite: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [open, openIdea, closeIdea] = useSheetParam("idea");
  const dragRef = useRef<string | null>(null);
  const [, setDragId] = useState<string | null>(null);
  const setDrag = (id: string | null) => { dragRef.current = id; setDragId(id); };
  const [overCol, setOverCol] = useState<BoardColumn | null>(null);
  const [line, setLine] = useState("");
  const [busy, setBusy] = useState(false);
  const [similar, setSimilar] = useState<{ id: string; label: string }[]>([]);
  const all = useMemo(() => Object.values(board.columns).flat(), [board]);
  const byId = useMemo(() => new Map(all.map((c) => [c.id, c])), [all]);
  const ideas = board.columns.ideas;

  async function addIdea() {
    const title = line.trim();
    if (!title || busy) return;
    setBusy(true);
    try {
      const r = await api<{ item: { id: string }; similar: { id: string; label: string }[] }>("/api/lab", { method: "POST", body: { title, ...(business ? { business } : {}) } });
      setLine(""); setSimilar(r.similar);
      toast.ok(r.similar.length ? "Идея добавлена. Есть похожие — смотрите ниже." : "Идея добавлена");
      router.refresh();
    } catch (e) { toast.error(e, "Идею не удалось сохранить"); } finally { setBusy(false); }
  }

  async function drop(col: BoardColumn) {
    const c = dragRef.current ? byId.get(dragRef.current) : null;
    setDrag(null); setOverCol(null);
    if (!c || c.column === col) return;
    if (c.kind === "idea") { toast.show({ text: "Идею превращают в гипотезу кнопкой «Сформулировать гипотезы» в её карточке, а не перетаскиванием.", tone: "info" }); return; }
    const to = targetOf(c, col);
    if (!to) { toast.show({ text: "Назад по шагам нельзя: эксперимент идёт вперёд или отменяется.", tone: "info" }); return; }
    try {
      const r = await api<Move>(`/api/lab/${c.id}/move`, { method: "POST", body: { to } });
      toast.ok(r.applied ? "Готово" : "Отправлено на апрув: ответ придёт в «Решения»");
      router.refresh();
    } catch (e) { toast.error(e, "Так перенести нельзя"); }
  }

  const tab = (v: string, label: string, n?: number) => (
    <Link href={v === "cycle" ? "/lab" : `/lab?view=${v}`} aria-current={view === v ? "page" : undefined}
      className={clsx("-mb-px flex min-h-[44px] items-center gap-1.5 border-b-2 px-3 text-sm font-semibold", view === v ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>
      {label}{!!n && <span className="num rounded-full bg-surface-sunken px-1.5 text-[11px] text-muted">{n}</span>}
    </Link>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="h1">Лаборатория</h1>
          <nav aria-label="Виды" className="mt-2 flex gap-1 border-b border-line">{tab("cycle", "Цикл")}{tab("knowledge", "Знания", board.counts.learnings)}</nav>
        </div>
        {view === "cycle" && canWrite && (
          <form onSubmit={(e) => { e.preventDefault(); void addIdea(); }} className="flex w-full max-w-md items-center gap-2" aria-label="Новая идея">
            <input className="input" value={line} onChange={(e) => setLine(e.target.value)} maxLength={300} placeholder="Идея одной строкой…" aria-label="Идея одной строкой" />
            <button type="submit" className="btn-primary shrink-0" disabled={!line.trim() || busy}>{busy ? "…" : "Добавить"}</button>
          </form>
        )}
      </div>

      {view === "cycle" && similar.length > 0 && (
        <div className="rounded-lg border border-ai/30 bg-ai-soft p-2.5 text-[13px]" role="status">
          {similar.map((s) => <div key={s.id}><span aria-hidden className="text-ai">≈</span> <Link href={`/lab/${s.id}`} className="underline">{s.label}</Link></div>)}
          <button type="button" className="mt-1 text-muted underline" onClick={() => setSimilar([])}>Скрыть</button>
        </div>
      )}

      {view === "cycle" ? (
        <>
          {board.waiting.length > 0 && (
            <p className="text-[14px]" data-lab-waiting><span className="font-semibold">Ждут вас:</span>{" "}
              {board.waiting.map((w, i) => <span key={w.kind}>{i > 0 && " · "}<Link href={w.href} className="text-info underline">{w.count} {w.label}</Link></span>)}
            </p>
          )}
          <div className="flex gap-3 overflow-x-auto pb-2 max-md:snap-x" data-lab-board>
            {BOARD_COLUMNS.map((col) => {
              const list = board.columns[col.id];
              return (
                <section key={col.id} aria-label={col.title} onDragOver={(e) => { e.preventDefault(); setOverCol(col.id); }} onDragLeave={() => setOverCol(null)} onDrop={(e) => { e.preventDefault(); void drop(col.id); }}
                  className={clsx("w-[min(272px,86vw)] shrink-0 rounded-xl p-2 ring-1 max-md:snap-start", overCol === col.id ? "bg-primary/5 ring-primary/40" : "bg-stone/60 ring-line")}>
                  <header className="mb-2 px-1.5"><h2 className="text-sm font-bold">{col.title} <span className="num font-semibold text-muted">({list.length})</span></h2><div className="text-[11px] text-muted">{col.hint}</div></header>
                  <div className="space-y-2">
                    {list.map((c) => <CardView key={c.id} c={c} onOpen={() => openIdea(c.id)} drag={setDrag} />)}
                    {list.length === 0 && <p className="rounded-lg border border-dashed border-line px-2 py-4 text-center text-[12px] text-muted">{col.id === "ideas" ? "Идей пока нет. Запишите первую строкой сверху." : "Пусто"}</p>}
                  </div>
                  {col.id === "ideas" && ideas.length > 0 && canWrite && (
                    <button type="button" className="btn-ghost mt-2 w-full text-[13px]" onClick={() => openIdea(ideas[0].id)}><span aria-hidden className="text-ai">✦</span> Сформулировать гипотезы из идей ({ideas.length})</button>
                  )}
                </section>
              );
            })}
          </div>
        </>
      ) : <Learnings items={learnings} q={q} />}

      <Sheet open={!!open && view === "cycle"} onClose={closeIdea} title="Идея" size="md"
        onPrev={() => { const i = ideas.findIndex((x) => x.id === open); if (i > 0) openIdea(ideas[i - 1].id); }}
        onNext={() => { const i = ideas.findIndex((x) => x.id === open); if (i >= 0 && i < ideas.length - 1) openIdea(ideas[i + 1].id); }}>
        {open && <IdeaPanel key={open} id={open} onClose={closeIdea} />}
      </Sheet>
    </div>
  );
}
