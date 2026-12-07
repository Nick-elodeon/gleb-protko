'use client';
import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Plus } from './cal-icons';
import { AppSelect } from './cal-controls';
import type { CalendarView } from '@/lib/content/cal/range';
import type { Translate } from './calendar-chip';
import { SummaryLine, type PeriodCounts } from './summary-line';
import { ViewSwitch } from './view-switch';

export type HeaderProps = {
  t: Translate; title: string; view: CalendarView; zoneNote: string;
  prevLabel: string; nextLabel: string; onPrev: () => void; onNext: () => void; onToday: () => void; onView: (view: CalendarView) => void;
  counts: PeriodCounts; progress: ReactNode;
  brands: ReadonlyArray<{ slug: string; name: string }>; brand: string; onBrand: (brand: string) => void;
  /** The «Фильтры · N» button with the popover or the sheet it opens. */
  filterSlot: ReactNode; phone: boolean;
  canAdd: boolean; onAdd: (trigger: HTMLElement | null) => void;
  /** The legend that is also the status filter: it stands in the header, in one row with the brand and the filters button. */
  legend: ReactNode;
  /** A viewer: a small «Только просмотр» mark after the date instead of a banner over the page. */
  readOnly: boolean;
};

/**
 * Three rows (T5, design 13): the date with the views and the one main button; the sum of the period with the time zone; the legend with the brand and the filters.
 * Every control of a row has one height (40, 44 on a phone). On a phone the brand lives in the filter sheet.
 */
export function CalendarHeader(p: HeaderProps) {
  const { t } = p;
  return <header className="cal-head" data-testid="calendar-header">
    <div className="cal-nav">
      <button type="button" className="cal-icon-btn" aria-label={p.prevLabel} onClick={p.onPrev}><ChevronLeft aria-hidden="true" size={18}/></button>
      <button type="button" className="cal-btn" title={t('cal.today.aria')} onClick={p.onToday}>{t('cal.today')}</button>
      <button type="button" className="cal-icon-btn" aria-label={p.nextLabel} onClick={p.onNext}><ChevronRight aria-hidden="true" size={18}/></button>
      <h2 className="cal-range" aria-live="polite">{p.title}</h2>
      {p.readOnly ? <>
        <span className="cal-ro-pill" role="note" title={t('cal.ro.banner')} aria-describedby="cal-ro-desc" data-testid="calendar-readonly">{t('cal.ro.pill')}</span>
        <span id="cal-ro-desc" hidden>{t('cal.ro.banner')}</span>
      </> : null}
    </div>
    <ViewSwitch view={p.view} onChange={p.onView} t={t} phone={p.phone}/>
    {p.canAdd ? <button type="button" className="cal-btn cal-btn-primary cal-add-idea" aria-label={t('cal.addIdea')} onClick={(event) => p.onAdd(event.currentTarget)}><Plus aria-hidden="true" size={16}/><span className="cal-add-text">{t('cal.addIdea')}</span></button> : null}
    <SummaryLine counts={p.counts} t={t} zone={p.zoneNote}/>
    <div className="cal-head-filters">
      {p.legend}
      <div className="cal-filters">
        {p.brands.length > 1 && !p.phone ? <AppSelect aria-label={t('cal.filter.brand')} value={p.brand} options={[{ value: 'all', label: t('cal.filter.brand.all') }, ...p.brands.map((item) => ({ value: item.slug, label: item.name || item.slug }))]} onValueChange={p.onBrand}/> : null}
        {p.filterSlot}
      </div>
    </div>
    {p.progress}
  </header>;
}
