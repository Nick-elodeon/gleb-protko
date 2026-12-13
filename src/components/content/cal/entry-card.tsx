'use client';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { X } from './cal-icons';
import { canMakeAs, MAKE_AS, type MakeAs } from '@/lib/content/cal/links';
import { safePermalink } from '@/lib/content/cal/permalink';
import type { CalKey } from '@/lib/content/cal/text';
import { titleLang } from '@/lib/content/cal/text';
import type { CalendarAccount, CalendarEntry } from '@/lib/content/cal/types';
import { brandLabel, brandStyle, coverSrc, entryTime, fullDay, formatKey, statusName } from './calendar-format';
import { FormatIcon, NetworkGlyph, StatusIcon } from './calendar-chip';
import { EntryExtras } from './cal-extras';
import { failureLine, subLine } from './entry-status-text';
import { useLayerShield } from './layer-shield';
import { t as tl } from '@/i18n';
import { seriesLabel } from '@/components/content/series/series-text';
import { Repeat } from './cal-icons';
import type { ViewCtx } from './view-context';

const MAIN_LABEL: Record<CalendarEntry['status'], CalKey> = {
  idea: 'cal.card.main.idea', generating: 'cal.card.main.generating', draft: 'cal.card.main.draft', review: 'cal.card.main.review', approved: 'cal.card.main.approved',
  scheduled: 'cal.card.main.scheduled', published: 'cal.card.main.published', failed: 'cal.card.main.failed',
};
const MAKE_LABEL: Record<MakeAs, CalKey> = { carousel: 'cal.format.carousel', story: 'cal.format.story', post: 'cal.format.photo', reel: 'cal.format.video', threads: 'cal.format.threads' };
const ACCOUNT_STATE: Record<string, CalKey> = { published: 'cal.state.published', waiting: 'cal.state.scheduled', failed: 'cal.state.failed', uncertain: 'cal.sub.unconfirmed.short' };
const provider = (value: string): 'instagram' | 'facebook' | 'threads' | null => (value === 'instagram' || value === 'facebook' || value === 'threads' ? value : null);

/** The label of the main button by what the entry is now; a post the network did not confirm opens its publication. */
const IDEA_MAIN: Partial<Record<CalendarEntry['format'], CalKey>> = { carousel: 'cal.card.main.idea.carousel', story: 'cal.card.main.idea.story', reel: 'cal.card.main.idea.video', threads: 'cal.card.main.idea.threads' };
/** An idea names what pressing the button makes («Сделать карусель»); an idea without a known format keeps the general «Сделать материал». */
export const mainLabelKey = (entry: Pick<CalendarEntry, 'status' | 'sub'> & { format?: CalendarEntry['format'] }): CalKey =>
  entry.sub === 'unconfirmed' ? 'cal.card.main.unconfirmed' : entry.status === 'idea' && entry.format ? IDEA_MAIN[entry.format] ?? MAIN_LABEL.idea : MAIN_LABEL[entry.status];

function Accounts({ ctx, accounts }: { ctx: ViewCtx; accounts: readonly CalendarAccount[] }) {
  const { t } = ctx;
  return <section className="cal-card-sec" aria-label={t('cal.card.accounts')}>
    <h3 className="cal-card-label">{t('cal.card.accounts')}</h3>
    <ul className="cal-card-accounts">
      {accounts.map((account) => {
        const net = provider(account.provider);
        return <li key={account.id || `${account.provider}:${account.format}`} className="cal-card-account" data-acc={account.state}>
          {net ? <NetworkGlyph network={net}/> : null}
          <span className="cal-card-account-name">{net ? t(`cal.net.${net}`) : account.provider}{account.format === 'story' ? ` · ${t('cal.format.story')}` : ''}</span>
          <span className="cal-card-account-state">{t(ACCOUNT_STATE[account.state] ?? 'cal.state.scheduled')}</span>
        </li>;
      })}
    </ul>
  </section>;
}

/**
 * One entry with its actions (design 7): the status and the reason, the cover, the title, where and when, the accounts, then the actions.
 * Here only links and the move sheet: nothing in the card changes the data in place (that is B3), so a press never spends credits or publishes.
 */
export function EntryCard({ ctx, entry, day, gone, onMove, canWrite }: {
  ctx: ViewCtx; entry: CalendarEntry | null; day: string; gone?: boolean; onMove: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null; canWrite: boolean;
}) {
  const { t, locale } = ctx;
  if (!entry) return <div className="cal-card-empty" data-testid="calendar-entry-empty"><p>{gone ? t('cal.card.gone') : t('cal.card.pick')}</p></div>;
  const cover = coverSrc(entry.cover);
  const time = entryTime(entry, ctx.zone, locale);
  const sub = subLine(t, entry);
  const unconfirmed = entry.sub === 'unconfirmed';
  const why = unconfirmed ? t('cal.card.unconfirmed') : failureLine(t, entry);
  const link = safePermalink(entry.permalink);
  const net = entry.permalink && link ? (/instagram/.test(link) ? 'Instagram' : /facebook/.test(link) ? 'Facebook' : /threads/.test(link) ? 'Threads' : null) : null;
  const make = ctx.canMake(entry) && canMakeAs(entry, { canCreate: true });
  const plan = ctx.planHref(entry);
  const movable = !!onMove && ctx.canDrag(entry);
  return <article className="cal-card-body" data-status={entry.status} data-sub={entry.sub} data-testid="calendar-entry-card" aria-label={t('cal.card.label')}>
    <header className="cal-card-status">
      <StatusIcon entry={entry}/>
      <strong>{statusName(t, entry)}</strong>
      {sub && !unconfirmed ? <span className="cal-card-sub">{sub}</span> : null}
    </header>
    {why ? <p className="cal-card-why">{why}</p> : null}
    {/* eslint-disable-next-line @next/next/no-img-element -- our own small cover from /api/media (?w=160), nothing to optimise */}
    <div className="cal-card-cover">{cover ? <img src={cover} alt="" decoding="async"/> : <FormatIcon format={entry.format} size={28}/>}</div>
    <h2 className="cal-card-title" lang={titleLang(entry.title)} title={entry.title}>{entry.title}</h2>
    <p className="cal-card-meta" style={brandStyle(entry.brand)}>
      <i className="cal-card-dot" aria-hidden="true"/>
      <span>{brandLabel(entry.brand)}</span><span aria-hidden="true">·</span>
      <FormatIcon format={entry.format} size={13}/><span>{t(formatKey(entry.format))}</span><span aria-hidden="true">·</span>
      <span>{time ? `${fullDay(locale, day)}, ${time}` : fullDay(locale, day)}</span>
    </p>
    {entry.series ? <p className="cal-card-series" data-testid="calendar-entry-series"><Repeat aria-hidden="true" size={14}/>{seriesLabel(entry.series)}</p> : null}
    <EntryExtras entry={entry} canWrite={canWrite} onDone={ctx.reload}/>
    {entry.accounts?.length ? <Accounts ctx={ctx} accounts={entry.accounts}/> : null}
    {!canWrite ? <p className="cal-card-viewer">{t('cal.card.viewer')}</p> : null}
    <div className="cal-card-actions">
      {/* stage 2: one clear main action — an idea «Сделать пост», a post that waits «Одобрить и запланировать» (on the post: preview first), else «Открыть пост» */}
      {entry.kind === 'idea' && ctx.canMake(entry)
        ? <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.makeHref(entry, (MAKE_AS as readonly string[]).includes(entry.format) ? entry.format as MakeAs : 'post')} prefetch={false} data-testid="calendar-entry-make">{tl("series.panel.make")}</Link>
        : entry.contentId && entry.status === 'review' && canWrite
          ? <>
            <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.hrefFor(entry)} prefetch={false} data-testid="calendar-entry-approve">{tl("series.go.one")}</Link>
            <p className="cal-card-hint">{tl("series.panel.approveHint")}</p>
          </>
          : entry.contentId
            ? <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.hrefFor(entry)} prefetch={false} data-testid="calendar-entry-open">{tl("series.panel.open")}</Link>
            : <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.hrefFor(entry)} prefetch={false}>{t(mainLabelKey({ status: entry.status, sub: entry.sub }))}</Link>}
      {entry.contentId && entry.status === 'review' && canWrite ? <Link className="cal-btn" href={ctx.hrefFor(entry)} prefetch={false}>{tl("series.panel.open")}</Link> : null}
      {link && net ? <a className="cal-btn" href={link} target="_blank" rel="noopener noreferrer">{t('cal.act.openPost', { net })}</a> : null}
      {make ? <div role="group" aria-label={t('cal.act.makeAs')} className="cal-card-make">
        <p className="cal-card-label" aria-hidden="true">{t('cal.act.makeAs')}</p>
        <div className="cal-card-make-grid">{MAKE_AS.map((format) => <Link key={format} className="cal-btn" href={ctx.makeHref(entry, format)} prefetch={false} data-make-as={format} aria-current={format === entry.format || (format === 'reel' && entry.format === 'reel') ? 'true' : undefined}>{t(MAKE_LABEL[format])}</Link>)}</div>
      </div> : null}
      <div className="cal-card-row">
        {movable ? <button type="button" className="cal-btn" onClick={(event) => onMove?.(entry, event.currentTarget)}>{t('cal.act.move')}</button> : null}
        {plan ? <Link className="cal-btn" href={plan} prefetch={false}>{t('cal.act.openPlan')}</Link> : null}
      </div>
    </div>
  </article>;
}

/** The card as a side panel on a narrow window and a full-screen sheet on a phone (the same solid `.cal-panel` as the day panel). */
export function EntryPanel({ ctx, entry, day, trigger, onClose, onMove, canWrite }: {
  ctx: ViewCtx; entry: CalendarEntry; day: string; trigger: HTMLElement | null; onClose: () => void; onMove: ((entry: CalendarEntry, trigger: HTMLElement | null) => void) | null; canWrite: boolean;
}) {
  const { t, locale } = ctx;
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  useLayerShield();
  const latest = useRef({ onClose, trigger });
  useEffect(() => { latest.current = { onClose, trigger }; });
  const alive = useRef(false);
  const closedByBack = useRef(false);
  useEffect(() => {
    alive.current = true;
    closeRef.current?.focus();
    // «Назад» on a phone closes the sheet instead of leaving the page
    if (!(window.history.state as { calEntrySheet?: boolean } | null)?.calEntrySheet) window.history.pushState({ ...(window.history.state ?? {}), calEntrySheet: true }, '');
    const onPop = () => { closedByBack.current = true; latest.current.onClose(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const layer = (event.target as HTMLElement | null)?.closest?.('[role="dialog"], [role="listbox"], [role="menu"]');
      if (layer && layer !== panelRef.current) return;
      event.preventDefault();
      latest.current.onClose();
    };
    window.addEventListener('popstate', onPop);
    document.addEventListener('keydown', onKey);
    return () => {
      alive.current = false;
      window.removeEventListener('popstate', onPop);
      document.removeEventListener('keydown', onKey);
      // the history entry the sheet added goes away with it (one tick later: a re-mount in the same tick keeps it)
      setTimeout(() => {
        if (!alive.current && !closedByBack.current && (window.history.state as { calEntrySheet?: boolean } | null)?.calEntrySheet) window.history.back();
      }, 0);
      latest.current.trigger?.focus?.();
    };
  }, []);
  return createPortal(<aside ref={panelRef} className="cal-panel cal-entry-panel" role="dialog" aria-label={t('cal.card.label')} data-testid="calendar-entry-panel" data-cal-layer>
    <header className="cal-panel-head">
      <div><h2 className="cal-panel-title">{fullDay(locale, day)}</h2></div>
      <button type="button" ref={closeRef} className="cal-icon-btn" aria-label={t('cal.card.close')} title={t('cal.card.close')} onClick={onClose}><X aria-hidden="true" size={18}/></button>
    </header>
    <div className="cal-panel-body"><EntryCard ctx={ctx} entry={entry} day={day} onMove={onMove ? (item, el) => { onClose(); onMove(item, el); } : null} canWrite={canWrite}/></div>
  </aside>, document.body);
}

export type { CalendarEntry };
