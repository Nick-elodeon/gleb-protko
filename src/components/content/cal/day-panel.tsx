'use client';
import { useEffect, useRef } from 'react';
import { DayExtras } from './cal-extras';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { CalendarDays, Plus, X } from './cal-icons';
import { safePermalink } from '@/lib/content/cal/permalink';
import type { CalendarEntry } from '@/lib/content/cal/types';
import { STATUS_ORDER, type StatusKey } from '@/lib/content/cal/status';
import { CalendarChip } from './calendar-chip';
import { EntryMenu } from './entry-menu';
import { fullDayOn, fullDay, GROUP_KEY } from './calendar-format';
import { failureLine, subLine } from './entry-status-text';
import { useLayerShield } from './layer-shield';
import type { ViewCtx } from './view-context';

/** The post a link points to, by its host; only a link that passed safePermalink gets here. */
function netOf(link: string): 'Instagram' | 'Facebook' | 'Threads' | null {
  try {
    const host = new URL(link).hostname;
    return host.includes('instagram') ? 'Instagram' : host.includes('facebook') ? 'Facebook' : host.includes('threads') ? 'Threads' : null;
  } catch { return null; }
}

/** Every entry of one day with its actions. A solid side panel on a computer, a full-screen sheet on a phone (CSS decides). */
export function DayPanel({ ctx, day, entries, trigger, onClose, onAdd, onMoveEntry }: {
  ctx: ViewCtx; day: string; entries: readonly CalendarEntry[]; trigger: HTMLElement | null;
  onClose: () => void; onAdd: ((trigger: HTMLElement | null) => void) | null; onMoveEntry: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null;
}) {
  const { t, locale } = ctx;
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayerShield();
  const panelRef = useRef<HTMLElement>(null);
  const latest = useRef({ onClose, trigger });
  useEffect(() => { latest.current = { onClose, trigger }; });
  // Opens with the focus on «Закрыть»; Escape or the close button hands the focus back to what opened the panel.
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // the move sheet opened from this panel, or a picker inside it, closes first: one Escape closes one layer
      const layer = (event.target as HTMLElement | null)?.closest?.('[role="dialog"], [role="listbox"], [role="menu"]');
      if (layer && layer !== panelRef.current) return;
      event.preventDefault();
      latest.current.onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); latest.current.trigger?.focus?.(); };
  }, []);
  const date = fullDay(locale, day);
  const groups = STATUS_ORDER.map((status) => [status, entries.filter((entry) => entry.status === status)] as [StatusKey, CalendarEntry[]]).filter(([, list]) => list.length);
  return createPortal(<aside ref={panelRef} className="cal-panel" role="dialog" aria-label={t('cal.a11y.dayPanel', { date: fullDayOn(locale, day) })} data-testid="calendar-day-panel" data-cal-layer>
    <header className="cal-panel-head">
      <div><h2 className="cal-panel-title">{date}</h2><p className="cal-panel-sub">{t('cal.day.summary', { n: entries.length })}</p></div>
      <button type="button" ref={closeRef} className="cal-icon-btn" aria-label={t('cal.day.close.aria')} title={t('cal.day.close')} onClick={onClose}><X aria-hidden="true" size={18}/></button>
    </header>
    <div className="cal-panel-body">
      <DayExtras ctx={ctx} day={day} slots/>
      {!entries.length ? <p className="cal-panel-empty">{t('cal.day.empty')}</p> : null}
      {groups.map(([group, list]) => <section key={group} className="cal-panel-group" aria-label={t(GROUP_KEY[group])}>
        <h3 className="cal-panel-group-title">{t(GROUP_KEY[group])}</h3>
        <ul className="cal-panel-list">
          {list.map((entry) => {
            const link = safePermalink(entry.permalink);
            const net = link ? netOf(link) : null;
            const unconfirmed = entry.sub === 'unconfirmed';
            // the name of a post the network did not confirm stands in the panel; its card says the same in words and what to do
            const sub = unconfirmed ? t('cal.sub.unconfirmed.short') : subLine(t, entry);
            const why = unconfirmed ? t('cal.card.unconfirmed') : failureLine(t, entry);
            return <li key={entry.key} className="cal-panel-item">
              <CalendarChip entry={entry} href={ctx.hrefFor(entry)} variant="row" locale={ctx.locale} zone={ctx.zone} day={day}/>
              {sub ? <p className="cal-panel-substatus" data-sub={entry.sub}>{sub}</p> : null}
              {why ? <p className="cal-panel-why">{why}</p> : null}
              <div className="cal-panel-actions">
                {unconfirmed ? <Link className="cal-btn" href={ctx.hrefFor(entry)} prefetch={false}>{t('cal.act.openPublication')}</Link> : null}
                {onMoveEntry && ctx.canDrag(entry) ? <button type="button" className="cal-btn" onClick={(event) => onMoveEntry(entry, event.currentTarget)}>{t('cal.act.move')}</button> : null}
                <EntryMenu ctx={ctx} entry={entry} onMove={null} showOpen={false} className="cal-icon-btn cal-panel-menu"/>
                {link && net ? <a className="cal-btn" href={link} target="_blank" rel="noopener noreferrer">{t('cal.act.openPost', { net })}</a> : null}
              </div>
            </li>;
          })}
        </ul>
      </section>)}
    </div>
    <footer className="cal-panel-foot">
      <button type="button" className="cal-btn" onClick={() => { onClose(); ctx.openDayView(day); }}><CalendarDays aria-hidden="true" size={16}/>{t('cal.day.open')}</button>
      {onAdd ? <button type="button" className="cal-btn cal-btn-primary" onClick={(event) => onAdd(event.currentTarget)}><Plus aria-hidden="true" size={16}/>{t('cal.day.add')}</button> : null}
    </footer>
  </aside>, document.body);
}
