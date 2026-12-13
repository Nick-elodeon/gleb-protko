'use client';
import { useLayoutEffect, useRef } from 'react';
import type { LegendCounts } from '@/lib/content/cal/filters';
import { STATUSES, type StatusKey } from '@/lib/content/cal/status';
import { StatusIcon, type Translate } from './calendar-chip';
import { STATUS_KEY } from './calendar-format';

/**
 * The legend over the grid is also the status filter (CAL-2 Z5, design 5.1): eight buttons with the number of entries each holds in the period.
 * Nothing chosen = everything is shown. The numbers are counted before the status filter, so a chip says how many entries it would show.
 * One row that scrolls sideways when the words are long (it never wraps); on a phone the empty statuses are left out until they are chosen.
 */
export function LegendFilter({ t, counts, selected, phone, onToggle, onReset, showReset, total }: {
  t: Translate; counts: LegendCounts; selected: readonly StatusKey[]; phone: boolean; onToggle: (status: StatusKey) => void; onReset: () => void; showReset: boolean; total: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const chosen = selected.length > 0;
  const shown = STATUSES.filter((status) => !phone || counts[status] > 0 || selected.includes(status));
  const live = chosen ? t('cal.legend.live', { states: STATUSES.filter((status) => selected.includes(status)).map((status) => t(STATUS_KEY[status])).join(', '), n: total }) : '';
 // Step 1: the statuses with nothing in them shrink to «icon + 0» (`data-tight`); step 2, if the row still does not fit: it scrolls sideways and fades at the right edge (`data-overflow`).
  // The attributes are set on the node itself (React never draws them), after a measure of the row without them, whenever the row or the words change.
  const signature = `${shown.join()}|${STATUSES.map((status) => `${counts[status]}${selected.includes(status) ? '*' : ''}`).join()}|${t('cal.legend.reset')}|${t(STATUS_KEY.idea)}|${showReset}`;
  useLayoutEffect(() => {
    const root = box.current, el = row.current;
    if (!root || !el) return;
    const fit = () => {
      root.removeAttribute('data-tight');
      root.removeAttribute('data-overflow');
      // round 2: an icon never stands without its word (the «icon + 0» step is gone): a row that does not fit scrolls sideways
      if (el.scrollWidth > el.clientWidth + 1) root.setAttribute('data-overflow', '');
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [signature]);
  return <div ref={box} className="cal-legend" data-testid="calendar-legend">
    <div ref={row} className="cal-legend-row" role="group" aria-label={t('cal.legend.aria')}>
      {shown.map((status) => {
        const on = selected.includes(status);
        return <button type="button" key={status} className="cal-legend-chip" aria-pressed={on} data-status={status} data-dim={chosen && !on ? '' : undefined} data-zero={counts[status] === 0 ? '' : undefined}
          aria-label={t('cal.legend.chip.aria', { state: t(STATUS_KEY[status]), n: counts[status] })} title={counts[status] === 0 ? t(STATUS_KEY[status]) : undefined} onClick={() => onToggle(status)}>
          <StatusIcon entry={{ status }}/>
          <span className="cal-legend-name">{t(STATUS_KEY[status])}</span>
          <span className="cal-legend-n">{counts[status]}</span>
        </button>;
      })}
    </div>
    {showReset ? <button type="button" className="cal-link cal-legend-reset" onClick={onReset}>{t('cal.legend.reset')}</button> : null}
    <p className="cal-sr" role="status" aria-live="polite">{live}</p>
  </div>;
}
