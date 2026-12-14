'use client';
import { useLayoutEffect, useRef } from 'react';
import type { LegendCounts } from '@/lib/content/cal/filters';
import { STATUSES, type StatusKey } from '@/lib/content/cal/status';
import { StatusIcon, type Translate } from './calendar-chip';
import { STATUS_KEY } from './calendar-format';

/**
 * Round 7: the legend speaks six words, not eight — «Идея · Готовится · Ждёт одобрения · Запланирован · Вышел · Ошибка». «Готовится» holds
 * the draft and the post being made, «Запланирован» the approved and the booked one (the cards keep their exact status). A press on a
 * group chooses (or clears) all of its statuses in the filter.
 */
export const LEGEND_GROUPS: readonly { key: StatusKey; statuses: readonly StatusKey[]; word: 'cal.legend.group.making' | null }[] = [
  { key: 'idea', statuses: ['idea'], word: null },
  { key: 'draft', statuses: ['generating', 'draft'], word: 'cal.legend.group.making' },
  { key: 'review', statuses: ['review'], word: null },
  { key: 'scheduled', statuses: ['approved', 'scheduled'], word: null },
  { key: 'published', statuses: ['published'], word: null },
  { key: 'failed', statuses: ['failed'], word: null },
];
/** The filter after a press on a group: all of its statuses on, or (when all are on) all off. */
export function toggleGroup(selected: readonly StatusKey[], group: readonly StatusKey[]): StatusKey[] {
  const all = group.every((status) => selected.includes(status));
  const next = all ? selected.filter((status) => !group.includes(status)) : [...selected, ...group.filter((status) => !selected.includes(status))];
  return STATUSES.filter((status) => next.includes(status));
}

/**
 * The legend over the grid is also the status filter (CAL-2 Z5, design 5.1): eight buttons with the number of entries each holds in the period.
 * Nothing chosen = everything is shown. The numbers are counted before the status filter, so a chip says how many entries it would show.
 * One row that scrolls sideways when the words are long (it never wraps); on a phone the empty statuses are left out until they are chosen.
 */
export function LegendFilter({ t, counts, selected, phone, onToggle, onSet, onReset, showReset, total }: {
  t: Translate; counts: LegendCounts; selected: readonly StatusKey[]; phone: boolean; onToggle: (status: StatusKey) => void; onReset: () => void; showReset: boolean; total: number;
  /** Round 7: a group chip sets the whole status filter at once (all its statuses on or off). */
  onSet?: (statuses: StatusKey[]) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const chosen = selected.length > 0;
  const groups = LEGEND_GROUPS.map((g) => ({ ...g, n: g.statuses.reduce((sum, status) => sum + counts[status], 0), on: g.statuses.every((status) => selected.includes(status)) }));
  const name = (g: (typeof groups)[number]) => (g.word ? t(g.word) : t(STATUS_KEY[g.key]));
  const shownGroups = groups.filter((g) => !phone || g.n > 0 || g.on);
  const shown = shownGroups.map((g) => g.key);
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
      {shownGroups.map((g) => {
        const press = () => (onSet ? onSet(toggleGroup(selected, g.statuses)) : g.statuses.forEach((status) => onToggle(status)));
        return <button type="button" key={g.key} className="cal-legend-chip" aria-pressed={g.on} data-status={g.key} data-dim={chosen && !g.on ? '' : undefined} data-zero={g.n === 0 ? '' : undefined}
          aria-label={t('cal.legend.chip.aria', { state: name(g), n: g.n })} title={g.statuses.length > 1 ? g.statuses.map((status) => t(STATUS_KEY[status])).join(' · ') : g.n === 0 ? name(g) : undefined} onClick={press}>
          <StatusIcon entry={{ status: g.key }}/>
          <span className="cal-legend-name">{name(g)}</span>
          <span className="cal-legend-n">{g.n}</span>
        </button>;
      })}
    </div>
    {showReset ? <button type="button" className="cal-link cal-legend-reset" onClick={onReset}>{t('cal.legend.reset')}</button> : null}
    <p className="cal-sr" role="status" aria-live="polite">{live}</p>
  </div>;
}
