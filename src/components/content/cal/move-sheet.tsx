'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from './cal-icons';
import { AppDateField } from './cal-controls';
import { parseDayKey } from '@/lib/content/cal/range';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { EntryLanguage } from '@/lib/content/cal/text';
import type { Translate } from './calendar-chip';
import { entryTime, longDay } from './calendar-format';
import { useLayerShield } from './layer-shield';

/**
 * The phone's way to move an entry (a touch never drags): our own date picker, never the system one. The time of day stays as it is
 * and is shown; a publication changes its time in its own card. The same sheet serves the «Перенести» button of the day panel.
 */
export function MoveSheet({ t, locale, zone, entry, day, today, trigger, onClose, onConfirm }: {
  t: Translate; locale: EntryLanguage; zone: string; entry: CalendarEntry; day: string; today: string; trigger: HTMLElement | null;
  onClose: () => void; onConfirm: (day: string) => void;
}) {
  const [value, setValue] = useState(day);
  const closeRef = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  useLayerShield();
  const latest = useRef({ onClose, trigger });
  useEffect(() => { latest.current = { onClose, trigger }; });
  useEffect(() => {
    closeRef.current?.focus();
    // a picker inside (our date field, the brand list) handles its own Escape first and marks it: then this layer stays open
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); latest.current.onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); latest.current.trigger?.focus?.(); };
  }, []);
  const time = entryTime(entry, zone, locale);
  const valid = !!parseDayKey(value) && value !== day;
  return createPortal(<div className="cal-pop cal-sheet" role="dialog" aria-label={t('cal.move.target', { date: longDay(locale, value) })} data-testid="calendar-move-sheet" data-cal-layer>
    <header className="cal-pop-head">
      <div><h2 className="cal-panel-title">{t('cal.act.move')}</h2><p className="cal-panel-sub cal-clip">{entry.title}</p></div>
      <button type="button" ref={closeRef} className="cal-icon-btn" aria-label={t('cal.qa.close')} title={t('cal.qa.close')} onClick={onClose}><X aria-hidden="true" size={18}/></button>
    </header>
    <div className="cal-field"><span className="cal-field-label">{t('cal.move.pickDate')}</span>
      <AppDateField aria-label={t('cal.move.pickDate')} locale={locale} value={value} min={today} required onChange={(next) => { if (next) setValue(next); }}/>
    </div>
    {time ? <p className="cal-field-note">{t('cal.move.pickTime')}: <span className="cal-chip-time">{time}</span></p> : null}
    <div className="cal-form-actions">
      <button type="button" className="cal-btn cal-btn-primary" disabled={!valid} onClick={() => { if (confirmed.current) return; confirmed.current = true; onConfirm(value); }}>{t('cal.move.confirm')}</button>
    </div>
  </div>, document.body);
}
