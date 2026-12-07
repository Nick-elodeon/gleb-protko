'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from './cal-icons';
import { AppSelect } from './cal-controls';
import { entryHref } from '@/lib/content/cal/links';
import { api } from '@/lib/api-client';
import { movedPlannedAtInZone, wallTimeOnDay } from '@/lib/content/cal/range';
import { clock } from '@/lib/content/cal/day-layout';
import { clipTitle } from '@/lib/content/cal/entries';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { CalKey } from '@/lib/content/cal/text';
import type { Translate } from './calendar-chip';
import { longDay } from './calendar-format';
import { useLayerShield } from './layer-shield';
import type { EntryLanguage } from '@/lib/content/cal/text';

export const QUICK_FORMAT_STORAGE_KEY = 'gp-cal-qa-format';
export const QUICK_FORMATS = ['carousel', 'story', 'post', 'reel', 'threads'] as const;
export type QuickFormat = (typeof QUICK_FORMATS)[number];
const FORMAT_LABEL: Record<QuickFormat, CalKey> = { carousel: 'cal.format.carousel', story: 'cal.format.story', post: 'cal.format.photo', reel: 'cal.format.video', threads: 'cal.format.threads' };
const IDEA_MAX = 500;

function lastFormat(): QuickFormat {
  try {
    const value = window.localStorage.getItem(QUICK_FORMAT_STORAGE_KEY);
    return (QUICK_FORMATS as readonly string[]).includes(value ?? '') ? (value as QuickFormat) : 'carousel';
  } catch { return 'carousel'; /* storage blocked: the first format is the default */ }
}
const newKey = () => (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`);

/**
 * One idea on one day, made by a person: no AI, no credits. «Создать сейчас» saves it and opens the editor with that idea;
 * «Сохранить идею» keeps it in the day. The request key changes only when the text, brand or format change, so a double press is one idea.
 */
export function QuickAdd({ t, locale, zone, day, minutes, brands, defaultBrand, trigger, onClose, onSaved, navigate }: {
  t: Translate; locale: EntryLanguage; zone: string; day: string;
  /** the minutes of the day the idea stands on (the «+» of an hour); left out: the idea has only the day */
  minutes?: number;
  brands: ReadonlyArray<{ slug: string; name: string }>; defaultBrand: string; trigger: HTMLElement | null;
  onClose: () => void; onSaved: (entry: CalendarEntry) => void; navigate: (href: string) => void;
}) {
  const [text, setText] = useState('');
  const [brand, setBrand] = useState(() => (brands.some((item) => item.slug === defaultBrand) ? defaultBrand : brands[0]?.slug ?? ''));
  const [format, setFormat] = useState<QuickFormat>('carousel');
  const [busy, setBusy] = useState<'now' | 'save' | null>(null);
  const [failed, setFailed] = useState(false);
  const inflight = useRef(false);
  useLayerShield();
  const requestKey = useRef(newKey());
  const area = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ onClose, trigger });
  useEffect(() => { latest.current = { onClose, trigger }; });
  useEffect(() => {
    // the last format used is read after mount: the server markup never depends on the device
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage exists only in the browser
    setFormat(lastFormat());
    area.current?.focus();
    // a picker inside (our date field, the brand list) handles its own Escape first and marks it: then this layer stays open
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); latest.current.onClose(); } };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); latest.current.trigger?.focus?.(); };
  }, []);

  const changed = () => { requestKey.current = newKey(); setFailed(false); };
  const idea = text.trim();
  const ready = idea.length > 0 && !!brand && !busy;

  async function submit(mode: 'now' | 'save') {
    if (inflight.current || !idea || !brand) return;
    inflight.current = true;
    setBusy(mode);
    setFailed(false);
    try {
      const onHour = minutes !== undefined;
      const plannedAt = (onHour ? wallTimeOnDay(day, minutes, zone) : movedPlannedAtInZone(null, day, zone)).toISOString();
      const time = clock(onHour ? minutes : 12 * 60);
      // a Threads text is made from a plain idea (the same «Threads из идеи» of the plan window): the idea first, then its text on the same day
      const planFormat = format === 'threads' ? 'post' : format;
      const created = await api<{ idea: { id: string; business: string | null } }>('/api/content/plan', { method: 'POST', body: { action: 'create', title: idea.slice(0, 200), business: brand, format: planFormat, date: day, time, ...(onHour ? { timeSet: true } : {}) } });
      const saved = { id: created.idea.id, brand: created.idea.business ?? brand, plannedAt };
      let threadsId: string | null = null, threadsWeek = '';
      if (format === 'threads') { const made = await api<{ id: string; weekStart: string }>('/api/content/plan', { method: 'POST', body: { action: 'threads', id: saved.id } }); threadsId = made.id; threadsWeek = made.weekStart; }
      try { window.localStorage.setItem(QUICK_FORMAT_STORAGE_KEY, format); } catch { /* storage blocked: the next time starts from the first format */ }
      const at = saved.plannedAt;
      const entry: CalendarEntry = threadsId
        ? { key: `threads:${threadsId}`, kind: 'threads', state: 'draft', status: 'draft', brand: saved.brand, at, timed: true, title: clipTitle(idea), format: 'threads', networks: ['threads'], ideaId: threadsId, threads: { week: threadsWeek }, move: null, rev: at }
        : { key: `idea:${saved.id}`, kind: 'idea', state: 'idea', status: 'idea', brand: saved.brand, at, timed: onHour, title: clipTitle(idea), format: format === 'threads' ? 'post' : format, networks: [], ideaId: saved.id, move: 'idea', rev: at };
      onSaved(entry);
      if (mode === 'now') navigate(entryHref(entry, { canCreate: true }));
      else onClose();
    } catch {
      // the text and the choices stay; the same key is reused on the next press only if nothing changed
      setFailed(true);
    } finally {
      inflight.current = false;
      setBusy(null);
    }
  }

  const date = longDay(locale, day);
  return createPortal(<div className="cal-pop" role="dialog" aria-label={t('cal.qa.title')} data-testid="calendar-quick-add" data-cal-layer>
    <form className="cal-form" onSubmit={(event) => { event.preventDefault(); void submit('save'); }}>
      <header className="cal-pop-head">
        <div><h2 className="cal-panel-title">{t('cal.qa.title')}</h2><p className="cal-panel-sub">{minutes !== undefined ? t('cal.qa.date.time', { date, time: clock(minutes) }) : t('cal.qa.date', { date })}</p></div>
        <button type="button" className="cal-icon-btn" aria-label={t('cal.qa.close')} title={t('cal.qa.close')} onClick={onClose}><X aria-hidden="true" size={18}/></button>
      </header>
      <label className="cal-field"><span className="cal-field-label">{t('cal.qa.idea')}</span>
        <textarea ref={area} className="cal-textarea" rows={3} maxLength={IDEA_MAX} value={text} placeholder={t('cal.qa.idea.ph', { example: t('cal.qa.example') })} onChange={(event) => { setText(event.target.value); changed(); }}/>
      </label>
      {brands.length > 1 ? <div className="cal-field"><span className="cal-field-label" id="cal-qa-brand">{t('cal.qa.brand')}</span>
        <AppSelect aria-labelledby="cal-qa-brand" value={brand} options={brands.map((item) => ({ value: item.slug, label: item.name || item.slug }))} onValueChange={(value) => { setBrand(value); changed(); }}/>
      </div> : null}
      <div className="cal-field"><span className="cal-field-label" id="cal-qa-format">{t('cal.qa.format')}</span>
        <div className="cal-seg" role="radiogroup" aria-labelledby="cal-qa-format">
          {QUICK_FORMATS.map((item) => <button type="button" key={item} role="radio" aria-checked={format === item} className="cal-seg-btn" data-on={format === item ? '' : undefined} onClick={() => { setFormat(item); changed(); }}>{t(FORMAT_LABEL[item])}</button>)}
        </div>
      </div>
      {failed ? <p className="cal-form-error" role="alert">{t('cal.qa.error')}</p> : null}
      <div className="cal-form-actions">
        <button type="button" className="cal-btn cal-btn-primary" disabled={!ready} onClick={() => { void submit('now'); }}>{busy === 'now' ? t('cal.qa.saving') : t('cal.qa.now')}</button>
        <button type="submit" className="cal-btn" disabled={!ready}>{busy === 'save' ? t('cal.qa.saving') : t('cal.qa.save')}</button>
      </div>
    </form>
  </div>, document.body);
}
