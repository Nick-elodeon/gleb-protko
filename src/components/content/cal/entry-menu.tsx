'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Ellipsis } from './cal-icons';
import { canMakeAs, MAKE_AS, type MakeAs } from '@/lib/content/cal/links';
import type { CalKey } from '@/lib/content/cal/text';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { ViewCtx } from './view-context';
import { ConfirmDialog } from '@/components/ui/confirm';
import { t as tl } from '@/i18n';
import { RepeatDialog } from './repeat-dialog';
import { SeriesScopeDialog } from './series-scope';
import { IdeaAnalyseButton } from '@/components/content/ie/idea-analyse-button';
import { ideaMenuKeys, ideaMenuLabel, makeFormatsFor } from '@/lib/content/idea-menu';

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

/** A post that may go out right now from «⋯» («Выложить сейчас», with a confirmation): made, not out yet, not being published. */
export const canPostNow = (entry: Pick<CalendarEntry, 'kind' | 'contentId' | 'status'>) => !!entry.contentId && entry.kind !== 'idea' && entry.kind !== 'threads' && ['review', 'approved', 'scheduled'].includes(entry.status);

/** Whether the «⋯» menu has anything to offer for this entry: «Перенести» for a movable one, «Сделать как» for an idea, «Изменить» for a post. */
export const entryMenuHasItems = (ctx: Pick<ViewCtx, 'canDrag' | 'canMake' | 'canWrite'>, entry: CalendarEntry, canMove: boolean) => (canMove && ctx.canDrag(entry)) || (!!ctx.canWrite?.(entry) && !!copyTarget(entry)) || (ctx.canMake(entry) && canMakeAs(entry, { canCreate: true })) || (!!entry.contentId && entry.kind !== 'idea');

const EDGE = 8, GAP = 4;
/**
 * Where the floating menu stands: under «⋯» with the right edges together; above it when the window ends below; always inside the window.
 * Round 7: it never covers the row of «⋯» itself (in the side panel it lay over «Сделать пост»): when it fits neither below nor above, it
 * takes the larger side and gets a `maxHeight` (it scrolls inside) instead of being pushed back over the buttons.
 */
export function menuPlace(anchor: Pick<DOMRect, 'top' | 'bottom' | 'right'>, menu: { width: number; height: number }, win: { width: number; height: number }, content?: { left: number; right: number }): { top: number; left: number; maxHeight?: number } {
  // inside the content column when there is one (a menu must not stick out over the side bar), else inside the window
  const min = Math.max(EDGE, content?.left ?? EDGE);
  const max = Math.min(win.width - EDGE, content?.right ?? win.width - EDGE) - menu.width;
  const left = Math.max(min, Math.min(anchor.right - menu.width, Math.max(min, max)));
  const below = win.height - EDGE - (anchor.bottom + GAP);
  const above = anchor.top - GAP - EDGE;
  if (menu.height <= below) return { top: anchor.bottom + GAP, left };
  if (menu.height <= above) return { top: anchor.top - GAP - menu.height, left };
  if (below >= above) return { top: anchor.bottom + GAP, left, maxHeight: Math.max(120, below) };
  const h = Math.max(120, above);
  return { top: Math.max(EDGE, anchor.top - GAP - h), left, maxHeight: h };
}

/**
 * «⋯» of one entry (list row, week card, day panel): Open, Move and, for an idea, «Сделать как: Карусель / Сторис / Видео / Threads».
 * Our own menu: a button that opens a list of links and buttons. Arrow keys, Home and End move between the items, Escape and Tab close it and
 * give the focus back to «⋯», a press outside closes it. The «Сделать как» items are plain links (the same deep links as the chip), nothing starts by itself.
 */
export function EntryMenu({ ctx, entry, onMove, showOpen = true, className = 'cal-row-menu', tabIndex, planHref = null, extra = null }: {
  ctx: ViewCtx; entry: CalendarEntry; onMove: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null;
  showOpen?: boolean; className?: string; tabIndex?: number;
  /** «Открыть в плане» (the side panel's card moves it here from its own buttons). */
  planHref?: string | null;
  /** More items of the card (e.g. «Разобрать заново»), shown before the danger part. */
  extra?: ReactNode;
}) {
  const { t } = ctx;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const leave = useRef(ctx.previewLeave);
  useEffect(() => { leave.current = ctx.previewLeave; });
  const [place, setPlace] = useState<{ top: number; left: number; maxHeight?: number } | null>(null);
  const move = !!onMove && ctx.canDrag(entry);
  const make = ctx.canMake(entry) && canMakeAs(entry, { canCreate: true });
  // every view (week card, day panel, list): copy / delete for an entry the person may change
  const target = ctx.canWrite?.(entry) ? copyTarget(entry) : null;
  const [copyOpen, setCopyOpen] = useState(false);
  const [delOpen, setDelOpen] = useState(false);
  const [nowOpen, setNowOpen] = useState(false);
  const now = !!ctx.canWrite?.(entry) && canPostNow(entry);
  const post = !!entry.contentId && entry.kind !== 'idea';
  // round 3: an idea has the same «⋯» items as the plan's idea window (idea-menu.ts); «Убрать из плана» instead of «Удалить»
  const idea = entry.kind === 'idea' && !!entry.ideaId && !!ctx.canWrite?.(entry);
  // round 4: the whole list of an idea comes from idea-menu.ts, the SAME as the plan's idea window (only «Открыть в плане» is extra here)
  const ideaKeys = idea ? ideaMenuKeys({ analysed: !!entry.ie, threads: !!entry.ie?.channels.some((c) => c.network === 'threads'), used: entry.status !== 'idea', business: true, where: 'calendar', canMove: move, canRepeat: !!target }) : [];
  const [labBusy, setLabBusy] = useState(false);
  // stage 2: a post of a series asks «Только эту · Эту и следующие · Всю серию» for «Перенести» and «Удалить»
  const [scope, setScope] = useState<'move' | 'delete' | null>(null);
  const inSeries = !!entry.series && !!entry.contentId;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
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
    // the phone's bottom bar covers the end of the window: a menu that would go under it opens upwards
    const bar = document.querySelector<HTMLElement>('[data-bottom-nav]');
    const barTop = bar && getComputedStyle(bar).display !== 'none' ? bar.getBoundingClientRect().top : window.innerHeight;
    // the menu's own height (scrollHeight), not the capped box of the last placement
    setPlace(menuPlace(anchor, { width: box.width, height: menu.current?.scrollHeight ?? box.height }, { width: window.innerWidth, height: Math.min(window.innerHeight, barTop) }, column ? { left: column.left, right: column.right } : undefined));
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
  // the first neutral item takes the focus once the menu is placed (a hidden element cannot) — never «Удалить» / «Убрать из плана»
  const placed = !!place;
  useEffect(() => { if (open && placed) (items().find((el) => !el.hasAttribute('data-danger') && !(el as HTMLButtonElement).disabled) ?? items()[0])?.focus(); }, [open, placed]);

  if (!move && !make && !target && !post && !planHref && !extra && !ideaKeys.length) return null;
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
    {open ? createPortal(<div ref={menu} className="cal-menu" data-float="" data-cal-layer role="menu" aria-label={t('cal.act.menu')} style={{ top: place?.top ?? 0, left: place?.left ?? 0, visibility: place ? 'visible' : 'hidden', ...(place?.maxHeight ? { maxHeight: place.maxHeight, overflowY: 'auto' as const } : {}) }}>
      {idea ? ideaKeys.filter((key) => key !== 'drop').map((key) => {
        const label = ideaMenuLabel(key, { analysed: !!entry.ie });
        switch (key) {
          case 'move': return <button key={key} type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-move" onClick={() => { close(false); onMove?.(entry, button.current); }}>{label}</button>;
          case 'repeat': return <button key={key} type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-copy" onClick={() => { close(false); setNote(null); setCopyOpen(true); }}>{label}</button>;
          case 'make': return !make ? null : <div key={key} role="group" aria-label={label}>
            <p className="cal-menu-label" aria-hidden="true">{label}</p>
            {makeFormatsFor(MAKE_AS, entry.format).map((format) => <Link key={format} role="menuitem" href={ctx.makeHref(entry, format)} prefetch={false} className="cal-menu-item" tabIndex={-1} data-make-as={format}>{t(MAKE_LABEL[format])}</Link>)}
          </div>;
          case 'analyse': return <IdeaAnalyseButton key={key} ideaId={entry.ideaId!} again={!!entry.ie} onDone={ctx.reload} menuItem/>;
          case 'lab': return <button key={key} type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} disabled={labBusy} data-testid="cal-idea-lab" onClick={async () => {
              setLabBusy(true);
              try { await fetch('/api/content/plan', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'lab', id: entry.ideaId }) }); close(false); ctx.reload(); } finally { setLabBusy(false); }
            }}>{label}</button>;
          case 'openPlan': return planHref ? <Link key={key} role="menuitem" href={planHref} prefetch={false} className="cal-menu-item" tabIndex={-1} onClick={() => close(false)} data-testid="cal-open-plan">{label}</Link> : null;
          default: return <Link key={key} role="menuitem" href={`/content/plan?idea=${entry.ideaId}&more=${key}`} prefetch={false} className="cal-menu-item" tabIndex={-1} onClick={() => close(false)} data-testid={`cal-idea-${key}`}>{label}</Link>;
        }
      }) : <>
        {showOpen ? <Link role="menuitem" href={ctx.hrefFor(entry)} prefetch={false} className="cal-menu-item" tabIndex={-1} onClick={() => close(false)}>{t('cal.act.open')}</Link> : null}
        {post ? <Link role="menuitem" href={ctx.hrefFor(entry)} prefetch={false} className="cal-menu-item" tabIndex={-1} onClick={() => close(false)} data-testid="cal-edit">{tl("series.edit")}</Link> : null}
        {inSeries && target ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-series-move" onClick={() => { close(false); setScope('move'); }}>{t('cal.act.move')}</button>
          : move ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-move" onClick={() => { close(false); onMove?.(entry, button.current); }}>{t('cal.act.move')}</button> : null}
        {target ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-copy" onClick={() => { close(false); setNote(null); setCopyOpen(true); }}>{tl("series.copy.menu")}</button> : null}
        {now ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} data-testid="cal-now" onClick={() => { close(false); setNote(null); setNowOpen(true); }}>{tl("content.editor.opublikovatSeychas")}</button> : null}
        {planHref ? <Link role="menuitem" href={planHref} prefetch={false} className="cal-menu-item" tabIndex={-1} onClick={() => close(false)} data-testid="cal-open-plan">{t('cal.act.openPlan')}</Link> : null}
        {make ? <div role="group" aria-label={t('cal.act.makeAs')}>
          <p className="cal-menu-label" aria-hidden="true">{t('cal.act.makeAs')}</p>
          {makeFormatsFor(MAKE_AS, entry.format).map((format) => <Link key={format} role="menuitem" href={ctx.makeHref(entry, format)} prefetch={false} className="cal-menu-item" tabIndex={-1} data-make-as={format}>{t(MAKE_LABEL[format])}</Link>)}
        </div> : null}
      </>}
      {extra ? <div className="cal-menu-extra">{extra}</div> : null}
      {/* «Удалить» last, apart from the rest; red only when pointed at */}
      {target && (!idea || ideaKeys.includes('drop')) ? <><hr className="cal-menu-sep" aria-hidden="true"/><button type="button" role="menuitem" className="cal-menu-item" data-danger="" tabIndex={-1} data-testid="cal-delete" onClick={() => { close(false); setNote(null); if (inSeries) setScope('delete'); else setDelOpen(true); }}>{idea ? ideaMenuLabel('drop', { analysed: false }) : t('cal.act.delete')}</button></> : null}
    </div>, document.body) : null}
    {copyOpen && target ? <RepeatDialog target={target} title={entry.title} start={rigaParts(entry.at)} onClose={() => setCopyOpen(false)} onDone={() => { setCopyOpen(false); ctx.reload(); }}/> : null}
    {scope && entry.contentId ? <SeriesScopeDialog ctx={ctx} entry={entry} postId={entry.contentId} action={scope} onClose={() => setScope(null)}
      onMoveOne={onMove && ctx.canDrag(entry) ? () => { setScope(null); onMove(entry, button.current); } : null}/> : null}
    <ConfirmDialog open={nowOpen} onClose={() => setNowOpen(false)} busy={busy} title={tl("content.editor.opublikovatSeychas2")}
      description={note ?? tl("content.editor.postUydetVInstagramSrazu")} confirmLabel={tl("content.editor.opublikovat")} cancelLabel={t('cal.copy.cancel')}
      onConfirm={async () => {
        if (!entry.contentId) return;
        setBusy(true); setNote(null);
        try {
          const call = (body: Record<string, unknown>) => fetch(`/api/posts/${entry.contentId}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
          // a planned post leaves its old time first (the post page does the same), then goes out now
          if (entry.status === 'approved' || entry.status === 'scheduled') {
            const u = await call({ action: 'unschedule' });
            if (!u.ok) { const j = await u.json().catch(() => ({})) as { error?: string }; setNote(t('cal.fail', { error: j.error ?? String(u.status) })); return; }
          }
          const r = await call({ action: 'approve', when: 'now' });
          const j = await r.json().catch(() => ({})) as { error?: string };
          if (!r.ok) { setNote(t('cal.fail', { error: j.error ?? String(r.status) })); return; }
          setNowOpen(false); ctx.reload();
        } finally { setBusy(false); }
      }}/>
    <ConfirmDialog open={delOpen} onClose={() => setDelOpen(false)} busy={busy} danger title={idea ? tl('content.cal.drop.title', { title: entry.title }) : t('cal.delete.title', { title: entry.title })}
      description={note ?? (idea ? tl('content.cal.drop.text') : t('cal.delete.text'))} confirmLabel={idea ? ideaMenuLabel('drop', { analysed: false }) : t('cal.delete.yes')} cancelLabel={t('cal.copy.cancel')}
      onConfirm={async () => { const j = await send({ action: 'delete' }); if (j) setDelOpen(false); }}/>
  </span>;
}
