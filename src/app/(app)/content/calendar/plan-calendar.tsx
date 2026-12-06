"use client";
/**
 * Календарь контента: посты и идеи плана на неделе (сетка по часам) или в месяце. Карточку можно перетащить мышью или пальцем
 * (нажать и подержать) на другой день / час: сразу видно, куда ляжет, после переноса — «Отменить» на 8 с. Опубликованное и
 * публикуемое не двигается; пост в расписании переносится только после подтверждения «снять с расписания и поставить заново».
 * Правила — `calendar-move.ts` (их же проверяет сервер).
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { Icon } from "@/components/ui";
import { Dialog } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm";
import { DateTimeField } from "@/components/ui/date-time-field";
import { useToast } from "@/components/ui/toast";
import { rigaLocalToIso, toRigaLocalInput } from "@/components/ui/datetime";
import { MakeChoices } from "@/components/content/idea-make";
import { IdeaScoreMini, IdeaScoreStrip } from "@/components/content/ie/idea-score-bars";
import { IdeaAnalyseButton } from "@/components/content/ie/idea-analyse-button";
import { ThreadsFromIdeaButton } from "@/components/content/ie/threads-from-idea-button";
import { DragGhost, dropClass, useCalendarDrag } from "@/components/content/calendar-drag";
import { api, errorMessage } from "@/lib/api-client";
import { LIVE_POST, dragRule, hourRange, planMove, sortDay, type CalItem, type DragRule, type DropTarget, type LockReason } from "@/lib/content/d/calendar-move";
import type { IdeaEngineMeta } from "@/lib/content/ie/schema";
import { t } from "@/i18n";

type Fmt = "story" | "post" | "carousel" | "reel";
type Biz = "polar" | "homestory";
export type CalCard = CalItem & {
  title: string; format: Fmt; business: Biz | null; dot: string; canApprove: boolean;
  chips: { id: string; label: string; word: string; tone: string }[];
  hook?: string | null; ie?: IdeaEngineMeta | null; error?: string | null; pending?: boolean;
};
type Slot = { date: string; time: string; format: Fmt; business: Biz };
type Props = {
  mode: "week" | "month"; days: string[]; today: string; rangeLabel: string; cards: CalCard[]; slots: Slot[];
  occasions: { id: string; date: string; name: string }[]; threads: { date: string; titles: string[] }[];
  canWrite: boolean; planOn: boolean;
  nav: { prev: string; next: string; today: string | null; week: string; month: string };
};

const TONE_CLASS: Record<string, string> = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", info: "bg-ink-2", muted: "bg-stone-3" };
const DELETABLE = ["draft", "ready", "rejected", "failed"];
const BIZ_NAME: Record<Biz, string> = { polar: "Polar", homestory: "HomeStory" };
const keyOf = (c: Pick<CalCard, "kind" | "id">) => `${c.kind}:${c.id}`;
const weekday = (d: string) => [t("content.calendarView.vs"), t("content.calendarView.pn"), t("content.calendarView.vt"), t("content.calendarView.sr"), t("content.calendarView.cht"), t("content.calendarView.pt"), t("content.calendarView.sb")][new Date(`${d}T12:00:00Z`).getUTCDay()];
const dayLabel = (d: string) => `${weekday(d)} ${Number(d.slice(8))}.${d.slice(5, 7)}`;
const fmtLabel = (f: Fmt) => ({ story: t("content.calendarView.storis"), post: t("content.calendarView.post"), carousel: t("content.calendarView.karusel"), reel: "Reels" })[f];
/** Why a card does not move (literal keys: the i18n check sees them). */
export function lockText(r: LockReason): string {
  switch (r) {
    case "published": return t("content.planCal.lock_published");
    case "publishing": return t("content.planCal.lock_publishing");
    case "live_no_rights": return t("content.planCal.lock_live_no_rights");
    case "idea_has_post": return t("content.planCal.lock_idea_has_post");
    case "idea_done": return t("content.planCal.lock_idea_done");
    case "threads": return t("content.planCal.lock_threads");
    default: return t("content.planCal.lock_no_rights");
  }
}
const nowLocal = () => toRigaLocalInput(new Date());

type Ovr = Record<string, { date: string | null; time: string | null; pending: boolean }>;
const pendingOnly = (m: Ovr): Ovr => Object.fromEntries(Object.entries(m).filter(([, v]) => v.pending));

export function PlanCalendar(p: Props) {
  const router = useRouter();
  const toast = useToast();
  // Optimistic positions: a moved card shows on its new place at once; server data wins once it arrives (router.refresh).
  const [ovr, setOvr] = useState<{ base: CalCard[]; map: Ovr }>({ base: p.cards, map: {} });
  const map = ovr.base === p.cards ? ovr.map : pendingOnly(ovr.map);
  const setOne = (k: string, v: Ovr[string] | null) => setOvr((o) => {
    const m = { ...(o.base === p.cards ? o.map : pendingOnly(o.map)) };
    if (v) m[k] = v; else delete m[k];
    return { base: p.cards, map: m };
  });
  const cards = useMemo(() => p.cards.map((c) => { const o = map[keyOf(c)]; return o ? { ...c, date: o.date, time: o.time, pending: o.pending } : c; }), [p.cards, map]);
  const rules = useMemo(() => new Map(cards.map((c) => [keyOf(c), dragRule(c, { canWrite: p.canWrite, canApprove: c.canApprove })])), [cards, p.canWrite]);
  const [confirm, setConfirm] = useState<{ card: CalCard; date: string; time: string } | null>(null);
  const [open, setOpen] = useState<CalCard | null>(null);

  async function send(card: CalCard, date: string, time: string) {
    if (card.kind === "idea") { await api("/api/content/plan", { method: "POST", body: { action: "move", id: card.id, date, time } }); return; }
    const iso = rigaLocalToIso(`${date}T${time}`);
    if (!iso) throw new Error(t("content.planCal.past"));
    if ((LIVE_POST as readonly string[]).includes(card.status)) {
      await api(`/api/posts/${card.id}`, { method: "POST", body: { action: "unschedule" } });
      try { await api(`/api/posts/${card.id}`, { method: "POST", body: { action: "approve", when: iso } }); }
      catch (e) { throw new Error(t("content.planCal.unscheduledOnly", { why: errorMessage(e) })); }
      return;
    }
    await api(`/api/posts/${card.id}`, { method: "PATCH", body: { scheduledAt: iso } });
  }

  /** Move with the optimistic state; `undo` = this call is the «Отменить» of an earlier move (it throws, the toast says it failed). */
  async function move(card: CalCard, date: string, time: string, undo = false) {
    const k = keyOf(card);
    setOne(k, { date, time, pending: true });
    try {
      await send(card, date, time);
      setOne(k, { date, time, pending: false });
      router.refresh();
      if (!undo) {
        const back = { ...card, date, time };
        toast.undo(t("content.planCal.moved", { when: `${dayLabel(date)}, ${time}` }), () => (card.date && card.time ? move(back, card.date, card.time, true) : undefined));
      }
    } catch (e) {
      setOne(k, null);
      router.refresh();
      if (undo) throw e;
      toast.error(e);
    }
  }

  /** A drop (or «Перенести» in the card): checks, then the confirm for a scheduled post, then the move. */
  function request(card: CalCard, to: DropTarget) {
    const rule = rules.get(keyOf(card));
    if (!rule?.draggable) { if (rule) toast.show({ text: lockText(rule.reason), tone: "neutral" }); return; }
    const plan = planMove(card, to, nowLocal());
    if (!plan.ok) { if (plan.problem === "past") toast.show({ text: t("content.planCal.past"), tone: "bad" }); return; }
    if (rule.needsUnschedule) { setConfirm({ card, date: plan.date!, time: plan.time! }); return; }
    void move(card, plan.date!, plan.time!);
  }

  const byKey = useMemo(() => new Map(cards.map((c) => [keyOf(c), c])), [cards]);
  const dnd = useCalendarDrag({
    onDrop: (k, to) => { const c = byKey.get(k); if (c) request(c, to); },
    isAllowed: (k, to) => { const c = byKey.get(k); return !!c && planMove(c, to, nowLocal()).ok; },
  });
  const dragged = dnd.drag ? byKey.get(dnd.drag.payload.key) : undefined;
  const where = dnd.drag?.target?.day && dragged
    ? dnd.allowed ? `${dayLabel(dnd.drag.target.day)}, ${dnd.drag.target.time ?? dragged.time ?? ""}` : t("content.planCal.notHere")
    : undefined;

  const cardView = (c: CalCard, compact = false) => {
    const rule = rules.get(keyOf(c))!;
    return <CardChip key={keyOf(c)} c={c} rule={rule} compact={compact} dragging={dnd.drag?.payload.key === keyOf(c)}
      bind={dnd.bind({ key: keyOf(c), label: c.title }, rule.draggable && !c.pending)} onOpen={() => setOpen(c)} />;
  };
  const dayCards = (d: string) => sortDay(cards.filter((c) => c.date === d));
  const empty = !cards.length;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={p.nav.prev} className="btn-ghost px-3" aria-label={t("content.planCal.prev")}>←</Link>
          <span className="min-w-36 text-center text-sm font-bold capitalize">{p.rangeLabel}</span>
          <Link href={p.nav.next} className="btn-ghost px-3" aria-label={t("content.planCal.next")}>→</Link>
          {p.nav.today && <Link href={p.nav.today} className="btn-quiet">{t("content.planCal.today")}</Link>}
          <span role="group" aria-label={t("content.planCal.viewLabel")} className="ml-1 inline-flex overflow-hidden rounded-full border border-line">
            <Link href={p.nav.week} aria-current={p.mode === "week" ? "page" : undefined} className={clsx("px-3 py-1 text-small", p.mode === "week" ? "bg-ink text-white" : "bg-white")}>{t("content.planCal.week")}</Link>
            <Link href={p.nav.month} aria-current={p.mode === "month" ? "page" : undefined} className={clsx("px-3 py-1 text-small", p.mode === "month" ? "bg-ink text-white" : "bg-white")}>{t("content.planCal.month")}</Link>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/content/studio" className="btn-primary px-3">{t("content.calendarView.novyyPost")}</Link>
          <Link href="/decisions?kind=post.publish" className="btn-ghost px-3">{t("content.calendarView.naSoglasovanii")}</Link>
        </div>
      </header>
      {p.canWrite && <p className="text-xs text-muted">{t("content.planCal.hint")}</p>}
      {empty && <p className="card p-3 text-sm text-muted">{t("content.planCal.empty")}</p>}

      {p.mode === "week" ? (
        <WeekGrid {...p} cards={cards} dayCards={dayCards} cardView={cardView} dnd={dnd} />
      ) : (
        <div data-drag-scroll className="-mx-1 overflow-x-auto px-1 pb-1">
          <div className="grid min-w-[720px] grid-cols-7 gap-1.5">
            {p.days.slice(0, 7).map((d) => <span key={d} className="px-1 text-xs font-bold text-muted">{weekday(d)}</span>)}
            {p.days.map((d) => {
              const other = d.slice(0, 7) !== p.days[10].slice(0, 7);
              const th = p.threads.find((x) => x.date === d);
              return (
                <div key={d} data-drop-day={d} data-testid="cal-day"
                  className={clsx("card min-h-28 space-y-1 p-1.5 transition-colors", other && "opacity-60", d === p.today && "border-primary", d < p.today && "bg-stone-2/40", dropClass(dnd.drag, d, dnd.allowed))}>
                  <div className={clsx("num flex items-center justify-between px-1 text-xs font-bold", d === p.today ? "text-primary" : "text-muted")}>
                    <span>{Number(d.slice(8))}</span>
                    {th && <ThreadsChip titles={th.titles} />}
                  </div>
                  {p.occasions.filter((o) => o.date === d).map((o) => <Link key={o.id} href="/content/trends?tab=season" className="block truncate rounded bg-warn/10 px-1.5 py-0.5 text-micro text-warn-text" title={o.name}>{o.name}</Link>)}
                  {dayCards(d).map((c) => cardView(c, true))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-ink-2" />{t("content.common.zaplanirovan")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-ok" />{t("content.common.opublikovan")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-warn" />{t("content.calendarView.naSoglasovanii")}</span>
        <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-bad" />{t("content.common.oshibka")}</span>
        {p.planOn && <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full border border-dashed border-ink-2" />{t("content.calendarView.ideyaIzPlana")}</span>}
        <span className="flex items-center gap-1.5"><Icon name="lock" className="h-3 w-3" />{t("content.planCal.legendLock")}</span>
      </div>

      <DragGhost drag={dnd.drag} allowed={dnd.allowed} where={where} />
      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} title={t("content.planCal.confirmTitle")}
        description={confirm ? t("content.planCal.confirmText", { when: `${dayLabel(confirm.date)}, ${confirm.time}` }) : undefined}
        confirmLabel={t("content.planCal.confirmOk")} cancelLabel={t("content.common.otmena")}
        onConfirm={() => { if (confirm) void move(confirm.card, confirm.date, confirm.time); setConfirm(null); }} />
      {open && <CardDialog c={open} rule={rules.get(keyOf(open)) ?? { draggable: false, reason: "no_rights" }} canWrite={p.canWrite} onClose={() => setOpen(null)}
        onMove={(date, time) => { request(open, { day: date, time }); setOpen(null); }} />}
    </div>
  );
}

type Dnd = ReturnType<typeof useCalendarDrag>;

/** Week: 7 day columns × hour rows. A card sits in its hour; a drop on the upper half of an hour = :00, the lower half = :30. */
function WeekGrid(p: Props & { dayCards: (d: string) => CalCard[]; cardView: (c: CalCard, compact?: boolean) => React.ReactNode; dnd: Dnd }) {
  const hours = hourRange([...p.cards.map((c) => c.time), ...p.slots.map((s) => s.time)]);
  const hourOf = (time: string | null) => Number((time ?? "12").slice(0, 2));
  return (
    <div data-drag-scroll className="-mx-1 overflow-x-auto px-1 pb-1">
      <div className="grid min-w-[820px] gap-x-1.5" style={{ gridTemplateColumns: "44px repeat(7, minmax(0, 1fr))" }}>
        <span />
        {p.days.map((d) => {
          const th = p.threads.find((x) => x.date === d);
          return (
            <div key={d} className={clsx("sticky top-0 z-10 space-y-1 rounded-t-lg bg-white px-1.5 pb-1.5 pt-1", d === p.today && "text-primary")}>
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-bold text-muted">{weekday(d)}</span>
                <span className={clsx("num text-sm", d === p.today && "font-bold text-primary")}>{Number(d.slice(8))}</span>
              </div>
              {th && <ThreadsChip titles={th.titles} />}
              {p.occasions.filter((o) => o.date === d).map((o) => <Link key={o.id} href="/content/trends?tab=season" className="block truncate rounded bg-warn/10 px-1.5 py-0.5 text-micro text-warn-text" title={o.name}>{o.name}</Link>)}
            </div>
          );
        })}
        {hours.map((h) => (
          <WeekRow key={h} h={h} {...p} hourOf={hourOf} />
        ))}
      </div>
    </div>
  );
}

function WeekRow({ h, days, today, dayCards, cardView, slots, dnd, hourOf }: Props & { h: number; dayCards: (d: string) => CalCard[]; cardView: (c: CalCard, compact?: boolean) => React.ReactNode; dnd: Dnd; hourOf: (t: string | null) => number }) {
  return (
    <>
      <span className="num -mt-1.5 pr-1 text-right text-micro text-muted">{String(h).padStart(2, "0")}:00</span>
      {days.map((d) => {
        const list = dayCards(d).filter((c) => hourOf(c.time) === h);
        const free = slots.filter((s) => s.date === d && hourOf(s.time) === h);
        return (
          <div key={d} data-drop-day={d} data-drop-hour={h} data-testid="cal-hour"
            className={clsx("min-h-11 space-y-1 border-t border-line/70 p-0.5 transition-colors", d === today && "bg-primary/[0.03]", d < today && "bg-stone-2/40", dropClass(dnd.drag, d, dnd.allowed, h))}>
            {list.map((c) => cardView(c))}
            {free.map((s) => (
              <Link key={`${s.time}${s.format}${s.business}`} href={`/content/studio?new=1&at=${d}T${s.time}&format=${s.format}`} title={t("content.planCal.freeSlot")}
                className="flex items-center gap-1 rounded-lg border border-dashed border-line px-1.5 py-1 text-micro text-muted hover:border-primary hover:text-primary">
                <span className="num font-bold">{s.time}</span><Icon name={s.format} className="h-3 w-3" /><span className="truncate">{fmtLabel(s.format)}</span>
              </Link>
            ))}
          </div>
        );
      })}
    </>
  );
}

function ThreadsChip({ titles }: { titles: string[] }) {
  return (
    <Link href="/content/threads" title={`${t("content.planCal.threadsTitle")}\n${titles.slice(0, 8).join("\n")}`}
      className="block truncate rounded bg-stone-2 px-1.5 py-0.5 text-micro text-ink-2 hover:bg-primary/10">
      {t("content.planCal.threads", { n: titles.length })}
    </Link>
  );
}

function CardChip({ c, rule, compact, dragging, bind, onOpen }: { c: CalCard; rule: DragRule; compact: boolean; dragging: boolean; bind: Record<string, unknown>; onOpen: () => void }) {
  const idea = c.kind === "idea";
  return (
    <button type="button" {...bind} onClick={onOpen} data-testid="cal-card" data-kind={c.kind} data-status={c.status}
      aria-label={`${c.time ?? ""} ${fmtLabel(c.format)}: ${c.title}${rule.draggable ? "" : ` — ${lockText(rule.reason)}`}`}
      title={rule.draggable ? t("content.planCal.dragHint") : lockText(rule.reason)}
      className={clsx("block w-full select-none rounded-lg px-1.5 py-1 text-left text-xs transition",
        idea ? "border border-dashed border-ink-2/60 bg-stone-2/70" : "bg-stone-2", c.status === "rejected" && "opacity-60",
        rule.draggable ? "cursor-grab hover:ring-1 hover:ring-primary active:cursor-grabbing" : "cursor-pointer",
        dragging && "opacity-40 ring-2 ring-primary", c.pending && "animate-pulse")}>
      <span className="flex items-center gap-1">
        <span className={clsx("h-2 w-2 shrink-0 rounded-full", c.dot)} />
        <span className="num font-bold">{c.time}</span>
        <Icon name={c.format} className="h-3.5 w-3.5 shrink-0 text-ink" />
        {c.business && !compact && <span className="truncate text-micro text-muted">{BIZ_NAME[c.business]}</span>}
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {c.chips.map((x) => <span key={x.id} title={`${x.label}: ${x.word}`} className={clsx("h-2 w-2 rounded-sm", TONE_CLASS[x.tone] ?? "bg-stone-3")} />)}
          {!rule.draggable && <Icon name="lock" className="h-3 w-3 text-muted" />}
        </span>
      </span>
      <span className={clsx("mt-0.5 block leading-snug text-ink", compact ? "truncate" : "line-clamp-2")}>{c.title}</span>
      {c.pending && <span className="block text-micro text-primary">{t("content.planCal.moving")}</span>}
      {!compact && idea && c.ie && <IdeaScoreMini ie={c.ie} />}
      {!compact && c.status === "failed" && <span className="block truncate text-micro text-bad-text">{t("content.common.oshibka")}</span>}
    </button>
  );
}

/** Click on a card: what it is, «Перенести» without dragging (keyboard, accessibility), open / make / delete. */
function CardDialog({ c, rule, canWrite, onClose, onMove }: { c: CalCard; rule: DragRule; canWrite: boolean; onClose: () => void; onMove: (date: string, time: string) => void }) {
  const router = useRouter();
  const toast = useToast();
  const [when, setWhen] = useState<string | null>(c.date && c.time ? rigaLocalToIso(`${c.date}T${c.time}`) : null);
  const [del, setDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const local = when ? toRigaLocalInput(when) : "";
  const changed = !!local && local !== `${c.date}T${c.time}`;
  return (
    <Dialog open onClose={onClose} title={`${fmtLabel(c.format)}${c.business ? ` · ${BIZ_NAME[c.business]}` : ""}${c.date ? ` · ${dayLabel(c.date)}, ${c.time}` : ""}`} description={c.title}
      footer={<>
        {c.kind === "post" ? <Link href={`/content/posts/${c.id}`} className="btn-primary min-h-[44px]">{t("content.calendarView.otkryt")}</Link> : <Link href="/content/plan" className="btn-quiet min-h-[44px]">{t("content.planCal.openPlan")}</Link>}
        <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose}>{t("content.planBoard.zakryt")}</button>
      </>}>
      <div className="space-y-4 text-sm">
        {c.hook && <p className="text-muted">{c.hook}</p>}
        {c.error && <p role="alert" className="rounded-lg border border-bad/30 bg-bad/5 px-3 py-2">{c.error}</p>}
        {c.ie ? <IdeaScoreStrip ie={c.ie} /> : c.kind === "idea" && canWrite && c.business ? (
          <div className="space-y-1.5 rounded-lg border border-dashed border-line p-2.5">
            <p className="text-micro text-muted">{t("content.ieAnalyse.none")}</p>
            <IdeaAnalyseButton ideaId={c.id} onDone={onClose} />
          </div>
        ) : null}
        <div className="space-y-1.5 border-t border-line pt-3">
          <p className="font-bold">{t("content.planCal.moveTo")}</p>
          {rule.draggable ? (
            <div className="flex flex-wrap items-start gap-2">
              <DateTimeField value={when} onChange={setWhen} hint={false} className="w-full min-w-0 sm:w-[290px]" />
              <button type="button" className="btn-ghost" disabled={!changed} onClick={() => onMove(local.slice(0, 10), local.slice(11, 16))}>{t("content.calendarView.perenesti")}</button>
            </div>
          ) : <p className="flex items-center gap-1.5 text-muted"><Icon name="lock" className="h-3.5 w-3.5" />{lockText(rule.reason)}</p>}
          {rule.draggable && rule.needsUnschedule && <p className="text-xs text-muted">{t("content.planCal.liveNote")}</p>}
        </div>
        {c.kind === "idea" && canWrite && c.business && (
          <div className="space-y-2 border-t border-line pt-3">
            <p className="font-bold">{t("content.planCal.make")}</p>
            <MakeChoices idea={{ id: c.id, title: c.title, format: c.format, business: c.business, hook: c.hook, postId: c.postId }} />
            <ThreadsFromIdeaButton ideaId={c.id} />
          </div>
        )}
        {c.kind === "post" && canWrite && DELETABLE.includes(c.status) && (
          <button type="button" className="btn-quiet text-bad-text" onClick={() => setDel(true)}>{t("content.common.udalit")}</button>
        )}
      </div>
      <ConfirmDialog open={del} onClose={() => setDel(false)} danger title={t("content.editor.udalitPost2")} description={t("content.editor.postIEgoIstoriya")} confirmLabel={t("content.common.udalit")} busy={busy}
        onConfirm={async () => {
          setBusy(true);
          try { await api(`/api/posts/${c.id}`, { method: "DELETE" }); toast.ok(t("content.editor.postUdalen")); router.refresh(); onClose(); } catch (e) { toast.error(e); }
          setBusy(false); setDel(false);
        }} />
    </Dialog>
  );
}
