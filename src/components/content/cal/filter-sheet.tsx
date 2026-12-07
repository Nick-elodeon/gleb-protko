'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ListFilter, X } from './cal-icons';
import { toggleIn, type LegendCounts } from '@/lib/content/cal/filters';
import { STATUSES, type StatusKey } from '@/lib/content/cal/status';
import type { CalKey } from '@/lib/content/cal/text';
import type { CalendarFormat, CalendarNetwork } from '@/lib/content/cal/types';
import { CALENDAR_NETWORKS, CALENDAR_TYPES, type CalendarType } from '@/lib/content/cal/url';
import { FormatIcon, NetworkGlyph, StatusIcon, type Translate } from './calendar-chip';
import { STATUS_KEY } from './calendar-format';
import { useLayerShield } from './layer-shield';

/** `brand` is only part of the choice in the phone sheet (a computer has the brand select in the header); 'all' or left out: every brand. */
export type FilterValue = { status: StatusKey[]; type: CalendarType[]; net: CalendarNetwork[]; brand?: string };
export type BrandOption = { slug: string; name: string };
export const EMPTY_FILTERS: FilterValue = { status: [], type: [], net: [] };

export const TYPE_KEY: Record<CalendarType, CalKey> = { carousel: 'cal.format.carousel', story: 'cal.format.story', photo: 'cal.format.photo', video: 'cal.format.video', threads: 'cal.format.threads' };
const TYPE_FORMAT: Record<CalendarType, CalendarFormat> = { carousel: 'carousel', story: 'story', photo: 'photo', video: 'reel', threads: 'threads' };
export const NET_KEY: Record<CalendarNetwork, CalKey> = { instagram: 'cal.net.instagram', facebook: 'cal.net.facebook', threads: 'cal.net.threads' };

function Chip({ on, label, onClick, children }: { on: boolean; label?: string; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="cal-fchip" aria-pressed={on} aria-label={label} onClick={onClick}>{children}</button>;
}

/** The same body in the popover and in the sheet: status (phone only: the computer has the legend), type, network. */
function Sections({ t, value, counts, phone, brands, onChange }: { t: Translate; value: FilterValue; counts: LegendCounts; phone: boolean; brands?: readonly BrandOption[]; onChange: (next: FilterValue) => void }) {
  const brand = value.brand ?? 'all';
  return <>
    {phone && brands && brands.length > 1 ? <section className="cal-fsec" aria-label={t('cal.filter.brand')}>
      <h3 className="cal-fsec-title" id="cal-fsec-brand">{t('cal.filter.brand')}</h3>
      <div className="cal-brand-list" role="radiogroup" aria-labelledby="cal-fsec-brand">
        {[{ slug: 'all', name: t('cal.filter.brand.all') }, ...brands.map((item) => ({ slug: item.slug, name: item.name || item.slug }))].map((item) =>
          <button type="button" key={item.slug} role="radio" aria-checked={brand === item.slug} className="cal-brand-row" onClick={() => onChange({ ...value, brand: item.slug })}>
            <span className="cal-brand-radio" aria-hidden="true"/><span className="cal-brand-name">{item.name}</span>
          </button>)}
      </div>
    </section> : null}
    {phone ? <section className="cal-fsec" aria-label={t('cal.filter.status')}>
      <h3 className="cal-fsec-title">{t('cal.filter.status')}</h3>
      <div className="cal-fgrid">
        {STATUSES.map((status) => <Chip key={status} on={value.status.includes(status)} label={t('cal.legend.chip.aria', { state: t(STATUS_KEY[status]), n: counts[status] })}
          onClick={() => onChange({ ...value, status: toggleIn(value.status, status, STATUSES) })}>
          <StatusIcon entry={{ status }}/><span className="cal-fchip-name">{t(STATUS_KEY[status])}</span><span className="cal-fchip-n">{counts[status]}</span>
        </Chip>)}
      </div>
    </section> : null}
    <section className="cal-fsec" aria-label={t('cal.filter.type')}>
      <h3 className="cal-fsec-title">{t('cal.filter.type')}</h3>
      <div className="cal-fgrid">
        {CALENDAR_TYPES.map((type) => <Chip key={type} on={value.type.includes(type)} onClick={() => onChange({ ...value, type: toggleIn(value.type, type, CALENDAR_TYPES) })}>
          <FormatIcon format={TYPE_FORMAT[type]} size={14}/><span className="cal-fchip-name">{t(TYPE_KEY[type])}</span>
        </Chip>)}
      </div>
    </section>
    <section className="cal-fsec" aria-label={t('cal.filter.net')}>
      <h3 className="cal-fsec-title">{t('cal.filter.net')}</h3>
      <div className="cal-fgrid">
        {CALENDAR_NETWORKS.map((net) => <Chip key={net} on={value.net.includes(net)} onClick={() => onChange({ ...value, net: toggleIn(value.net, net, CALENDAR_NETWORKS) })}>
          <NetworkGlyph network={net}/><span className="cal-fchip-name">{t(NET_KEY[net])}</span>
        </Chip>)}
      </div>
    </section>
  </>;
}

type LayerProps = {
  t: Translate; phone: boolean; value: FilterValue; counts: LegendCounts; trigger: RefObject<HTMLElement | null>; brands?: readonly BrandOption[];
  /** How many entries of the shown period a set of filters leaves (the number on «Показать»). */
  matchCount: (draft: FilterValue) => number; onApply: (next: FilterValue) => void; onClose: () => void;
};

/** Phone: a full-screen solid sheet. The choice is kept as a draft and applied by «Показать (N)»; ✕, Escape and the Back button drop it. */
function PhoneSheet({ t, value, counts, trigger, brands, matchCount, onApply, onClose }: Omit<LayerProps, 'phone'>) {
  useLayerShield();
  const [draft, setDraft] = useState<FilterValue>(() => ({ status: [...value.status], type: [...value.type], net: [...value.net], brand: value.brand ?? 'all' }));
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const pending = useRef<FilterValue | null>(null);
  const latest = useRef({ onApply, onClose, trigger });
  useEffect(() => { latest.current = { onApply, onClose, trigger }; });
  const n = matchCount(draft);

  // «Назад» closes the sheet and stays on the calendar: the sheet owns one history entry while it is open. Every way out ends in the popstate below,
  // so the choice of «Показать» is written to the address after the entry is gone (the address of the page is the one that keeps the filters).
  useEffect(() => {
    // a development double mount runs this twice: only one entry is added
    if (!window.history.state?.calFilterSheet) window.history.pushState({ ...(window.history.state ?? {}), calFilterSheet: true }, '', window.location.href);
    const onPop = () => {
      const apply = pending.current;
      pending.current = null;
      if (apply) latest.current.onApply(apply);
      latest.current.onClose();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const leave = useCallback((apply: FilterValue | null) => {
    pending.current = apply;
    if (window.history.state?.calFilterSheet) window.history.back();
    else { if (apply) latest.current.onApply(apply); latest.current.onClose(); }
  }, []);

  useEffect(() => {
    closeRef.current?.focus();
    const opener = latest.current.trigger;
    return () => { opener.current?.focus?.(); };
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); leave(null); return; }
    if (event.key !== 'Tab') return;
    const items = [...(rootRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ?? [])];
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  };
  return createPortal(<div ref={rootRef} className="cal-filter-sheet" role="dialog" aria-modal="true" aria-label={t('cal.a11y.sheet')} data-testid="calendar-filter-sheet" data-cal-layer onKeyDown={onKeyDown}>
    <header className="cal-filter-head">
      <h2 className="cal-filter-title">{t('cal.filter.title')}</h2>
      <button type="button" ref={closeRef} className="cal-icon-btn" aria-label={t('cal.filter.close.aria')} onClick={() => leave(null)}><X aria-hidden="true" size={18}/></button>
    </header>
    <div className="cal-filter-body"><Sections t={t} value={draft} counts={counts} phone brands={brands} onChange={setDraft}/></div>
    <footer className="cal-filter-foot">
      {n === 0 ? <p className="cal-filter-none" role="status">{t('cal.filter.noMatch')}</p> : null}
      <div className="cal-filter-actions">
        <button type="button" className="cal-btn" onClick={() => setDraft({ status: [], type: [], net: [], brand: 'all' })}>{t('cal.legend.reset')}</button>
        <button type="button" className="cal-btn cal-btn-primary" onClick={() => leave(draft)}>{t('cal.filter.apply', { n })}</button>
      </div>
    </footer>
  </div>, document.body);
}

/** Computer: a solid popover under the button. A choice applies at once; Escape and a click outside close it and the focus goes back to the button. */
function Popover({ t, value, counts, trigger, onApply, onClose, onReset }: Omit<LayerProps, 'phone' | 'matchCount'> & { onReset: () => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ onClose, trigger });
  useEffect(() => { latest.current = { onClose, trigger }; });
  // it opens under the left edge of the button and slides sideways until the whole layer is inside the window (a narrow window wraps the header and the button can sit anywhere)
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 12;
    const shift = rect.right > window.innerWidth - margin ? window.innerWidth - margin - rect.right : rect.left < margin ? margin - rect.left : 0;
    if (shift) el.style.translate = `${shift}px 0`;
  }, []);
  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>('.cal-fchip')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // an open select or menu inside the page closes first
      if ((event.target as HTMLElement | null)?.closest?.('[role="listbox"], [role="menu"]')) return;
      event.preventDefault();
      latest.current.onClose();
      latest.current.trigger.current?.focus?.();
    };
    const onPress = (event: Event) => {
      const target = event.target as Node | null;
      if (!target || rootRef.current?.contains(target) || latest.current.trigger.current?.contains(target)) return;
      latest.current.onClose();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPress, true);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('pointerdown', onPress, true); };
  }, []);
  return <div ref={rootRef} className="cal-filter-pop" role="dialog" aria-label={t('cal.a11y.sheet')} data-testid="calendar-filter-pop" data-cal-layer>
    <header className="cal-filter-head">
      <h2 className="cal-filter-title">{t('cal.filter.title')}</h2>
      <button type="button" className="cal-icon-btn" aria-label={t('cal.filter.close.aria')} onClick={() => { onClose(); trigger.current?.focus?.(); }}><X aria-hidden="true" size={18}/></button>
    </header>
    <div className="cal-filter-body"><Sections t={t} value={value} counts={counts} phone={false} onChange={onApply}/></div>
    <footer className="cal-filter-foot"><div className="cal-filter-actions"><button type="button" className="cal-btn" onClick={onReset}>{t('cal.legend.reset')}</button></div></footer>
  </div>;
}

/** The «Фильтры · N» button and the layer it opens: a popover on a computer, a full-screen sheet on a phone. */
export function FilterControl({ t, phone, value, counts, count, brands, matchCount, onChange, onReset }: {
  t: Translate; phone: boolean; value: FilterValue; counts: LegendCounts; count: number; /** the brands of the phone sheet (the first section); a computer has the select in the header */ brands?: readonly BrandOption[]; matchCount: (draft: FilterValue) => number;
  onChange: (next: FilterValue) => void; onReset: () => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return <div className="cal-filter-wrap">
    <button type="button" ref={button} className="cal-btn cal-filter-btn" aria-haspopup="dialog" aria-expanded={open} aria-label={count ? t('cal.filter.btn.n', { n: count }) : t('cal.filter.btn')} data-active={count ? '' : undefined} data-count={count || undefined} data-testid="calendar-filter-btn" onClick={() => setOpen((was) => !was)}>
      <ListFilter aria-hidden="true" size={16}/><span className="cal-filter-text">{count ? t('cal.filter.btn.n', { n: count }) : t('cal.filter.btn')}</span>
    </button>
    {open && !phone ? <Popover t={t} value={value} counts={counts} trigger={button} onApply={onChange} onClose={close} onReset={onReset}/> : null}
    {open && phone ? <PhoneSheet t={t} value={value} counts={counts} trigger={button} brands={brands} matchCount={matchCount} onApply={onChange} onClose={close}/> : null}
  </div>;
}

/** The type and network choices as removable chips under the legend; on a phone the legend can be scrolled out of sight, so the statuses are counted here too. */
export function ActiveFilters({ t, value, phone, onChange }: { t: Translate; value: FilterValue; phone: boolean; onChange: (patch: Partial<FilterValue>) => void }) {
  const items: Array<{ id: string; text: string; name: string; remove: () => void }> = [
    ...value.type.map((type) => ({ id: `type:${type}`, text: t('cal.filter.chip.type', { v: t(TYPE_KEY[type]) }), name: t(TYPE_KEY[type]), remove: () => onChange({ type: value.type.filter((item) => item !== type) }) })),
    ...value.net.map((net) => ({ id: `net:${net}`, text: t('cal.filter.chip.net', { v: t(NET_KEY[net]) }), name: t(NET_KEY[net]), remove: () => onChange({ net: value.net.filter((item) => item !== net) }) })),
    ...(phone && value.status.length ? [{ id: 'status', text: t('cal.filter.chip.status', { n: value.status.length }), name: t('cal.filter.status'), remove: () => onChange({ status: [] }) }] : []),
  ];
  if (!items.length) return null;
  return <ul className="cal-active" aria-label={t('cal.filter.active.aria')} data-testid="calendar-active-filters">
    {items.map((item) => <li key={item.id}><span className="cal-active-chip">{item.text}
      <button type="button" className="cal-active-x" aria-label={t('cal.filter.chip.remove.aria', { v: item.name })} onClick={item.remove}><X aria-hidden="true" size={14}/></button></span></li>)}
  </ul>;
}
