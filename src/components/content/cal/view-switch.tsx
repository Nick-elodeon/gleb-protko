'use client';
import type { CalendarView } from '@/lib/content/cal/range';
import type { CalKey } from '@/lib/content/cal/text';
import type { Translate } from './calendar-chip';

/** The zoom of the calendar: День / Неделя / Месяц. «Список» is not here: it is the plan's own view in the one row above (P1-14), so there is one «Список». */
export const VIEWS: ReadonlyArray<{ id: CalendarView; key: CalKey; phone: boolean }> = [
  { id: 'day', key: 'cal.view.day', phone: true },
  { id: 'week', key: 'cal.view.week', phone: true },
  { id: 'month', key: 'cal.view.month', phone: true },
];

/** Day / Week / Month as one pill; the capsule slides under the chosen word with a CSS transform (no script animation). */
export function ViewSwitch({ view, onChange, t, phone = false }: { view: CalendarView; onChange: (view: CalendarView) => void; t: Translate; phone?: boolean }) {
  const items = VIEWS.filter((item) => !phone || item.phone);
  const index = Math.max(0, items.findIndex((item) => item.id === view));
  return <div className="cal-switch" role="group" aria-label={t('cal.a11y.view.switch')} data-testid="calendar-view-switch" style={{ ['--cal-switch-i' as string]: index, ['--cal-switch-n' as string]: items.length }}>
    <span className="cal-switch-capsule" aria-hidden="true"/>
    {items.map((item) => <button type="button" key={item.id} className="cal-switch-btn" aria-pressed={view === item.id} data-view={item.id} onClick={() => onChange(item.id)}>{t(item.key)}</button>)}
  </div>;
}
