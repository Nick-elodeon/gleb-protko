'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Ellipsis } from './cal-icons';
import { canMakeAs, MAKE_AS, type MakeAs } from '@/lib/content/cal/links';
import type { CalKey } from '@/lib/content/cal/text';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { ViewCtx } from './view-context';

const MAKE_LABEL: Record<MakeAs, CalKey> = { carousel: 'cal.format.carousel', story: 'cal.format.story', post: 'cal.format.photo', reel: 'cal.format.video', threads: 'cal.format.threads' };

/** Whether the «⋯» menu has anything to offer for this entry: «Перенести» for a movable one, «Сделать как» for an idea. */
export const entryMenuHasItems = (ctx: Pick<ViewCtx, 'canDrag' | 'canMake'>, entry: CalendarEntry, canMove: boolean) => (canMove && ctx.canDrag(entry)) || (ctx.canMake(entry) && canMakeAs(entry, { canCreate: true }));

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

  if (!move && !make) return null;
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
      {move ? <button type="button" role="menuitem" className="cal-menu-item" tabIndex={-1} onClick={() => { close(false); onMove?.(entry, button.current); }}>{t('cal.act.move')}</button> : null}
      {make ? <div role="group" aria-label={t('cal.act.makeAs')}>
        <p className="cal-menu-label" aria-hidden="true">{t('cal.act.makeAs')}</p>
        {MAKE_AS.map((format) => <Link key={format} role="menuitem" href={ctx.makeHref(entry, format)} prefetch={false} className="cal-menu-item" tabIndex={-1} data-make-as={format}>{t(MAKE_LABEL[format])}</Link>)}
      </div> : null}
    </div>, document.body) : null}
  </span>;
}
