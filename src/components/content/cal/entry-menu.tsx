'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Ellipsis } from './cal-icons';
import { canMakeAs, MAKE_AS, type MakeAs } from '@/lib/content/cal/links';
import type { CalKey } from '@/lib/content/cal/text';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { ViewCtx } from './view-context';
import { Dialog } from '@/components/ui/dialog';
import { ConfirmDialog } from '@/components/ui/confirm';
import { t as tl } from '@/i18n';
import { WhenPicker, initialPlan, planCheck, planSpec, UNTIL_DEFAULT_DAYS, type WhenPlan } from '@/components/content/series/when-picker';
import { expandSeries, isoWeekday } from '@/lib/content/series/rule';
import { SeriesScopeDialog } from './series-scope';

const RIGA = 'Europe/Riga';
const rigaParts = (iso: string) => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: RIGA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(iso));
  const g = (k: string) => f.find((x) => x.type === k)?.value ?? '00';
  return { day: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}` };
};
const plusDays = (ymd: string, n: number) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
/** Every day from `from` to `to` inclusive (max 31), or null when the range is wrong. */
export const daysBetween = (from: string, to: string): string[] | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) return null;
  const out: string[] = [];
  for (let d = from; d <= to && out.length <= 31; d = plusDays(d, 1)) out.push(d);
  return out.length > 31 ? null : out;
};
/** Copy / delete work on a plan idea and on a panel post that is not out yet (owner 13.12: «копировать и удалять из календаря»). */
const copyTarget = (entry: CalendarEntry) => (entry.ideaId && entry.kind === 'idea' ? { ideaId: entry.ideaId } : entry.contentId && entry.kind !== 'published' ? { postId: entry.contentId } : null);


const MAKE_LABEL: Record<MakeAs, CalKey> = { carousel: 'cal.format.carousel', story: 'cal.format.story', post: 'cal.format.photo', reel: 'cal.format.video', threads: 'cal.format.threads' };

/** Whether the «⋯» menu has anything to offer for this entry: «Перенести» for a movable one, «Сделать как» for an idea. */
export const entryMenuHasItems = (ctx: Pick<ViewCtx, 'canDrag' | 'canMake' | 'canWrite'>, entry: CalendarEntry, canMove: boolean) => (canMove && ctx.canDrag(entry)) || (!!ctx.canWrite?.(entry) && !!copyTarget(entry)) || (ctx.canMake(entry) && canMakeAs(entry, { canCreate: true }));

const EDGE = 8, GAP = 4;
/** Where the floating menu stands: under «⋯» with the right edges together; above it when the window ends below; always inside the window. */
export function menuPlace(anchor: Pick<DOMRect, 'top' | 'bottom' | 'right'>, menu: { width: number; height: number }, win: { width: number; height: number }, content?: { left: number; right: number }): { top: number; left: number } {
  // inside the content column when there is one (a menu must not stick out over the side bar), else inside the window
  const min = Math.max(EDGE, content?.left ?? EDGE);
  const max = Math.min(win.width - EDGE, content?.right ?? win.width - EDGE) - menu.width;
  const left = Math.max(min, Math.min(anchor.right - menu.width, Math.max(min, max)));
  let top = anchor.bottom + GAP;
  if (top + menu.height > win.height - EDGE) {
    top = anchor.top - GAP - menu.height;
    if (top < EDGE) top = Math.max(EDGE, win.height - EDGE - menu.height);
  }
  return { top, left };
}

/**
 * «⋯» of one entry (list row, week card, day panel): Open, Move and, for an idea, «Сделать как: Карусель / Сторис / Видео / Threads».
 * Our own menu: a button that opens a list of links and buttons. Arrow keys, Home and End move between the items, Escape and Tab close it and
 * give the focus back to «⋯», a press outside closes it. The «Сделать как» items are plain links (the same deep links as the chip), nothing starts by itself.
 */
export function EntryMenu({ ctx, entry, onMove, showOpen = true, className = 'cal-row-menu', tabIndex }: {
  ctx: ViewCtx; entry: CalendarEntry; onMove: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null;
  showOpen?: boolean; className?: string; tabIndex?: number;
}) {
  const { t } = ctx;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const leave = useRef(ctx.previewLeave);
  useEffect(() => { leave.current = ctx.previewLeave; });
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const move = !!onMove && ctx.canDrag(entry);
  const make = ctx.canMake(entry) && canMakeAs(entry, { canCreate: true });
  // every view (week card, day panel, list): copy / delete for an entry the person may change
  const target = ctx.canWrite?.(entry) ? copyTarget(entry) : null;
  const [copyOpen, setCopyOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  // stage 2: a post of a series asks «Только эту · Эту и следующие · Всю серию» for «Перенести» and «Удалить»
  const [scope, setScope] = useState<'move' | 'delete' | null>(null);
  const inSeries = !!entry.series && !!entry.contentId;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const start = rigaParts(entry.at);
  // «Повторить на другие дни…»: the same picker as «Когда выйдет» — every week on this entry's weekday at its time, from the next week, four weeks
  const [plan, setPlan] = useState<WhenPlan>(() => ({ ...initialPlan(null), mode: 'repeat', freq: 'weekly', byWeekday: [isoWeekday(start.day)], time: start.time, start: plusDays(start.day, 7), until: plusDays(start.day, 7 + UNTIL_DEFAULT_DAYS), dates: [plusDays(start.day, 7)] }));
  const check = planCheck(plan);
  const send = async (body: Record<string, unknown>) => {
    setBusy(true); setNote(null);
    try {
      const r = await fetch('/api/content/calendar/copy', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...target, ...body }) });
      const j = await r.json().catch(() => ({})) as { error?: string; created?: number };
      if (!r.ok) { setNote(t('cal.fail', { error: j.error ?? String(r.status) })); return null; }
      ctx.reload();
      return j;
    } finally { setBusy(false); }
  };
  const items = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  const close = useCallback((focusBack: boolean) => { setOpen(false); setPlace(null); if (focusBack) button.current?.focus(); }, []);

  // The menu floats in the body (a week card clips what sticks out of it): placed under «⋯», kept inside the window, and it follows the button.
  const reposition = useCallback(() => {
    const anchor = button.current?.getBoundingClientRect(), box = menu.current?.getBoundingClientRect();
    if (!anchor || !box) return;
    if (anchor.bottom < 0 || anchor.top > window.innerHeight || anchor.right < 0 || anchor.left > window.innerWidth) { close(false); return; }
    const column = button.current?.closest('.cal-page')?.getBoundingClientRect();
    setPlace(menuPlace(anchor, box, { width: window.innerWidth, height: window.innerHeight }, column ? { left: column.left, right: column.right } : undefined));
  }, [close]);
  useLayoutEffect(() => { if (open) reposition(); }, [open, reposition]);
  useEffect(() => {
    if (!open) return;
    leave.current();
    let frame = 0;
    const again = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(reposition); };
    window.addEventListener('resize', again);
    window.addEventListener('scroll', again, true);
    const outside = (event: Event) => {
      const target = event.target as Node | null;
      if (!root.current?.contains(target) && !menu.current?.contains(target)) { setOpen(false); setPlace(null); }
    };
    document.addEventListener('pointerdown', outside);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', again); window.removeEventListener('scroll', again, true); document.removeEventListener('pointerdown', outside); };
  }, [open, reposition]);
  // the first item takes the focus once the menu is placed (a hidden element cannot)
  const placed = !!place;
  useEffect(() => { if (open && placed) items()[0]?.focus(); }, [open, placed]);

  if (!move && !make && !target) return null;
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (!open) return;
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key === 'Tab') { event.preventDefault(); close(true); return; }
    const next = event.key === 'ArrowDown' ? (at + 1) % list.length : event.key === 'ArrowUp' ? (at <= 0 ? list.length - 1 : at - 1) : event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    list[next]?.focus();
  };
  return <span ref={root} className="cal-entry-menu" data-cal-menu onKeyDown={onKeyDown}>
    <button type="button" ref={button} className={className} tabIndex={tabIndex} aria-haspopup="menu" aria-expanded={open} aria-label={t('cal.act.menu.aria', { title: entry.title })} title={t('cal.act.menu')}
      onClick={() => { if (open) close(false); else setOpen(true); }} onKeyDown={(event) => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true); } }}><Ellipsis aria-hidden="true" size={18}/></button>
    {open ? createPortal(<div ref={menu} className="cal-menu" data-float="" data-cal-layer role="menu" aria-label={t('cal.act.menu')} style={{ top: place?.top ?? 0, left: place?.left ?? 0, visibility: place ? 'visible' : 'hidden' }}>
      {showOpen ? <Link role="menuitem" href={ctx.hrefFor(entry)} prefetch={false} className="cal-menu-item" tabIndex={-1} onClick={() => close(false)}>{t('cal.act.open')}</Link> : null}
      {inSeries ? <Link role="menuitem" href={ctx.hrefFor(entry)} prefetch={false} className="cal-menu-item" tabIndex={-1} onClick={() => close(false)} data-testid="cal-edit">{tl("series.edit")}</Link> : null}
      {inSeries && target ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-series-move" onClick={() => { close(false); setScope('move'); }}>{t('cal.act.move')}</button>
        : move ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} onClick={() => { close(false); onMove?.(entry, button.current); }}>{t('cal.act.move')}</button> : null}
      {target ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-copy" onClick={() => { close(false); setNote(null); setCopyOpen(true); }}>{tl("series.copy.menu")}</button> : null}
      {target ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-delete" onClick={() => { close(false); setNote(null); if (inSeries) setScope('delete'); else setDelOpen(true); }}>{t('cal.act.delete')}</button> : null}
      {make ? <div role="group" aria-label={t('cal.act.makeAs')}>
        <p className="cal-menu-label" aria-hidden="true">{t('cal.act.makeAs')}</p>
        {MAKE_AS.map((format) => <Link key={format} role="menuitem" href={ctx.makeHref(entry, format)} prefetch={false} className="cal-menu-item" tabIndex={-1} data-make-as={format}>{t(MAKE_LABEL[format])}</Link>)}
      </div> : null}
    </div>, document.body) : null}
    {copyOpen ? <Dialog open onClose={() => !busy && setCopyOpen(false)} persistent={busy} size="md" title={tl("series.copy.title", { title: entry.title })} description={tl("series.copy.hint")}
      footer={<>
        <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => setCopyOpen(false)}>{t('cal.copy.cancel')}</button>
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy || !check.n || !!check.problem} data-testid="cal-copy-go"
          onClick={async () => {
            const spec = planSpec(plan);
            const first = spec ? expandSeries(spec)[0] : null;
            if (!spec || !first) return;
            const j = await send({ action: 'copy', dates: [first.date], time: first.time, spec });
            if (j) { setCopyOpen(false); setNote(null); }
          }}>{tl("series.copy.go", { n: check.n })}</button>
      </>}>
      <WhenPicker plan={plan} setPlan={setPlan} modes={['dates', 'repeat']} disabled={busy}/>
      {note ? <p className="mt-2 text-sm text-bad-text" role="alert">{note}</p> : null}
    </Dialog> : null}
    {scope && entry.contentId ? <SeriesScopeDialog ctx={ctx} entry={entry} postId={entry.contentId} action={scope} onClose={() => setScope(null)}
      onMoveOne={onMove && ctx.canDrag(entry) ? () => { setScope(null); onMove(entry, button.current); } : null}/> : null}
    <ConfirmDialog open={delOpen} onClose={() => setDelOpen(false)} busy={busy} danger title={t('cal.delete.title', { title: entry.title })}
      description={note ?? t('cal.delete.text')} confirmLabel={t('cal.delete.yes')} cancelLabel={t('cal.copy.cancel')}
      onConfirm={async () => { const j = await send({ action: 'delete' }); if (j) setDelOpen(false); }}/>
  </span>;
}
