"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Money } from "@/components/ui";
import { api as request, errorMessage } from "@/lib/api-client";
import { t } from "@/i18n";

export type BoardCard = { id: string; title: string; sub: string; value: number; days: number; late: boolean; stage: string; href: string; flag?: string; biz: "polar" | "homestory";
  /** «Заявки» (16.12): чипы изделий, инициалы ответственного, вторая пометка (просрочка ответа) и пометка «ИИ предложил». */
  chips?: string[]; owner?: string | null; alert?: string; ai?: string;
  /** Этапы, куда карточку можно перенести (у химчистки нет «Замера» и «КП», у пошива нет «Забора»). Без списка — любые колонки. */
  allowed?: string[] };
/** `count`/`sum` — итоги этапа с сервера, когда на доске показана только часть карточек (большие перенесённые воронки). */
/** `color` — цвет этапа из источника (Bitrix красит колонки), полоской над заголовком. */
export type BoardColumn = { key: string; label: string; count?: number; sum?: number; color?: string | null };
const HEX = /^#[0-9a-f]{3,8}$/i;

/** Kanban with drag-and-drop plus a keyboard/mobile-friendly stage select on each card. */
export function Board({ columns, cards, moveBase, field = "stage", confirmMove }: {
  columns: BoardColumn[]; cards: BoardCard[]; moveBase: string; field?: string;
  confirmMove?: (card: BoardCard, to: string) => Promise<Record<string, unknown> | null>;
}) {
  const router = useRouter();
  const [items, setItems] = useState(cards);
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<BoardCard | null>(null);
  const can = (c: BoardCard | null | undefined, to: string) => !c?.allowed || c.allowed.includes(to);
  const [err, setErr] = useState<string | null>(null);
  const moving = useRef(new Set<string>());
  // The server is the source of truth: when the page re-renders with fresh props (router.refresh, another user, a stage changed
  // from a card), the board takes them. Cards currently being moved keep their optimistic position until the request ends.
  useEffect(() => {
    setItems((cur) => cards.map((c) => (moving.current.has(c.id) ? (cur.find((x) => x.id === c.id) ?? c) : c)));
  }, [cards]);
  const move = async (id: string, to: string) => {
    const card = items.find((c) => c.id === id);
    if (!card || card.stage === to || moving.current.has(id)) return;
    if (!can(card, to)) { setErr(t("clients.board.stageNotForCard", { stage: columns.find((c) => c.key === to)?.label ?? to })); return; }
    let extra: Record<string, unknown> = {};
    if (confirmMove) { const r = await confirmMove(card, to); if (r === null) return; extra = r; }
    const before = card;
    moving.current.add(id);
    setItems((cur) => cur.map((c) => (c.id === id ? { ...c, stage: to, days: 0, late: false } : c)));
    try { await request(`${moveBase}${id}`, { method: "PATCH", body: { [field]: to, ...extra } }); setErr(null); moving.current.delete(id); router.refresh(); }
    catch (e) { moving.current.delete(id); setItems((cur) => cur.map((c) => (c.id === id ? before : c))); setErr(errorMessage(e, t("clients.board.neUdalosPerenestiKartochku"))); }
  };
  return (
    <>
      {err && <div role="alert" className="mb-3 rounded-lg bg-bad/10 px-3 py-2 text-sm text-bad-text">{err}</div>}
      <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 md:-mx-8 md:px-8">
        {columns.map((col) => {
          const list = items.filter((c) => c.stage === col.key);
          const sum = col.sum ?? list.reduce((s, c) => s + c.value, 0);
          const count = col.count ?? list.length;
          return (
            <section key={col.key} aria-label={col.label}
              onDragOver={(e) => { if (!can(dragging, col.key)) return; e.preventDefault(); setOver(col.key); }} onDragLeave={() => setOver(null)}
              onDrop={(e) => { e.preventDefault(); setOver(null); setDragging(null); move(e.dataTransfer.getData("text/plain"), col.key); }}
              className={clsx("flex w-[272px] min-w-[272px] max-w-[272px] shrink-0 flex-col rounded-xl bg-stone-2/70 p-2 transition-colors", over === col.key && "bg-primary/10", dragging && !can(dragging, col.key) && "opacity-40")}>
              {col.color && HEX.test(col.color) && <div aria-hidden className="mb-1.5 h-1 rounded-full" style={{ background: col.color }} />}
              {/* Длинные названия этапов (из Bitrix бывают в сотни символов) — две строки и полное название в подсказке. */}
              <header className="flex items-baseline justify-between gap-2 px-1.5 pb-2 pt-1" title={col.label}>
                <h3 className="min-w-0 text-small font-semibold"><span className="line-clamp-2 break-words [overflow-wrap:anywhere]">{col.label}</span></h3>
                <span className="flex shrink-0 items-center gap-1.5">{sum > 0 && <Money short value={sum} className="text-xs font-semibold text-ink" />}<span className="num rounded-full bg-white px-1.5 text-micro text-muted" title={t("clients.board.sdelok", { count })}>{count}</span></span>
              </header>
              <div className="flex min-h-[60px] flex-col gap-2">
                {list.map((c) => (
                  <article key={c.id} draggable onDragStart={(e) => { e.dataTransfer.setData("text/plain", c.id); setDragging(c); }} onDragEnd={() => { setDragging(null); setOver(null); }}
                    className={clsx("group cursor-grab rounded-[10px] border border-line bg-white p-3 active:cursor-grabbing rail", c.biz === "polar" ? "rail-polar" : "rail-homestory")}>
                    <Link href={c.href} className="block text-sm font-semibold leading-snug hover:text-primary">{c.title}</Link>
                    <div className="mt-0.5 truncate text-xs text-muted">{c.sub}</div>
                    {c.chips && c.chips.length > 0 && <div className="mt-1.5 flex flex-wrap gap-1">{c.chips.map((x) => <span key={x} className="rounded-full border border-line px-1.5 text-micro text-muted">{x}</span>)}</div>}
                    {c.ai && <div className="mt-1.5 rounded bg-primary/10 px-1.5 py-0.5 text-micro font-semibold text-primary" data-ai-pending>{c.ai}</div>}
                    {c.alert && <div className="mt-1.5 rounded bg-bad/10 px-1.5 py-0.5 text-micro font-semibold text-bad-text" data-overdue>{c.alert}</div>}
                    <div className="mt-2.5 flex items-center gap-2 text-xs">
                      {c.value > 0 && <Money value={c.value} className="font-semibold" />}
                      {c.flag && <span className="rounded bg-warn/10 px-1.5 py-0.5 font-semibold text-warn-text">{c.flag}</span>}
                      <span className={clsx("num ml-auto", c.late ? "font-semibold text-bad-text" : "text-muted")} title={t("clients.board.dneyNaEtape")}>{t("clients.board.dn", { days: c.days })}</span>
                      {c.owner && <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-stone-2 text-micro font-semibold" title={c.owner}>{c.owner.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase()}</span>}
                    </div>
                    <select aria-label={t("clients.board.perenestiNaEtap")} value={c.stage} onChange={(e) => move(c.id, e.target.value)}
                      className="mt-2 w-full rounded-md border border-line bg-stone px-2 py-1 text-xs text-muted md:sr-only md:focus:not-sr-only md:group-hover:not-sr-only">
                      {columns.filter((x) => x.key === c.stage || can(c, x.key)).map((x) => <option key={x.key} value={x.key}>{x.label.length > 80 ? `${x.label.slice(0, 79)}…` : x.label}</option>)}
                    </select>
                  </article>
                ))}
              </div>
              {count > list.length && <p className="px-1.5 pt-2 text-xs text-muted">{t("clients.board.escheVSpiske", { n: count - list.length })}</p>}
            </section>
          );
        })}
      </div>
    </>
  );
}
