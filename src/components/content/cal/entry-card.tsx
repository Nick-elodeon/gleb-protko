'use client';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { X } from './cal-icons';
import { MAKE_AS, type MakeAs } from '@/lib/content/cal/links';
import { safePermalink } from '@/lib/content/cal/permalink';
import type { CalKey } from '@/lib/content/cal/text';
import { titleLang } from '@/lib/content/cal/text';
import type { CalendarAccount, CalendarEntry } from '@/lib/content/cal/types';
import { brandLabel, brandStyle, coverSrc, coverVideo, entryTime, fullDay, formatKey, statusName } from './calendar-format';
import { FormatIcon, NetworkGlyph, StatusIcon, planTimeOf } from './calendar-chip';
import { threadsHref } from '@/lib/content/threads-href';
import { EntryExtras } from './cal-extras';
import { failureLine, subLine } from './entry-status-text';
import { useLayerShield } from './layer-shield';
import { t as tl } from '@/i18n';
import { seriesShort } from '@/components/content/series/series-text';
import { Repeat } from './cal-icons';
import type { ViewCtx } from './view-context';
import { EntryMenu } from './entry-menu';
import { entryPrimary } from '@/lib/content/ui/primary';

const MAIN_LABEL: Record<CalendarEntry['status'], CalKey> = {
  idea: 'cal.card.main.idea', generating: 'cal.card.main.generating', draft: 'cal.card.main.draft', review: 'cal.card.main.review', approved: 'cal.card.main.approved',
  scheduled: 'cal.card.main.scheduled', published: 'cal.card.main.published', failed: 'cal.card.main.failed',
};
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
  const video = cover ? undefined : coverVideo(entry.cover);
  const time = entryTime(entry, ctx.zone, locale);
  const sub = subLine(t, entry);
  const unconfirmed = entry.sub === 'unconfirmed';
  const why = unconfirmed ? t('cal.card.unconfirmed') : failureLine(t, entry);
  const link = safePermalink(entry.permalink);
  const net = entry.permalink && link ? (/instagram/.test(link) ? 'Instagram' : /facebook/.test(link) ? 'Facebook' : /threads/.test(link) ? 'Threads' : null) : null;
  const plan = ctx.planHref(entry);
  const main = entryPrimary({ kind: entry.kind, status: entry.status, canMake: ctx.canMake(entry), canApprove: canWrite && !!entry.contentId });
  const movable = !!onMove && ctx.canDrag(entry);
  return <article className="cal-card-body" data-status={entry.status} data-sub={entry.sub} data-testid="calendar-entry-card" aria-label={t('cal.card.label')}>
    <header className="cal-card-status">
      <StatusIcon entry={entry}/>
      <strong>{statusName(t, entry)}</strong>
      {sub && !unconfirmed ? <span className="cal-card-sub">{sub}</span> : null}
    </header>
    {why ? <p className="cal-card-why">{why}</p> : null}
    {/* round 6: the first slide / photo, or the Reels video's first frame; without media a compact format mark, not a big grey tile */}
    {cover
      // eslint-disable-next-line @next/next/no-img-element -- our own public file, nothing to optimise
      ? <div className="cal-card-cover" data-testid="calendar-entry-cover"><img src={cover} alt="" decoding="async"/></div>
      : video
        ? <div className="cal-card-cover" data-testid="calendar-entry-cover"><video src={video} muted playsInline preload="metadata" aria-hidden="true"/></div>
        : <div className="cal-card-cover" data-empty="" data-testid="calendar-entry-nocover"><FormatIcon format={entry.format} size={20}/></div>}
    <h2 className="cal-card-title" lang={titleLang(entry.title)} title={entry.title}>{entry.title}</h2>
    <p className="cal-card-meta" style={brandStyle(entry.brand)}>
      <i className="cal-card-dot" aria-hidden="true"/>
      <span>{brandLabel(entry.brand)}</span><span aria-hidden="true">·</span>
      <FormatIcon format={entry.format} size={13}/><span>{t(formatKey(entry.format))}</span><span aria-hidden="true">·</span>
      <span title={time ? t(planTimeOf(entry) ? 'cal.chip.planTip' : 'cal.chip.atTip') : undefined}>{time ? `${fullDay(locale, day)}, ${planTimeOf(entry) && !entry.threads ? t('cal.chip.plan', { time }) : time}` : fullDay(locale, day)}</span>
    </p>
    {/* round 9: «Повторяется: каждый день 08:00. Каждый повтор — отдельный пост.» and the way to the series (it is managed on its post) */}
    {entry.series ? <p className="cal-card-series" data-testid="calendar-entry-series"><Repeat aria-hidden="true" size={14}/>
      <span>{tl('content.cal.card.series', { text: seriesShort(entry.series) })}{entry.contentId && canWrite ? <> <Link className="cal-link" href={ctx.hrefFor(entry)} prefetch={false} data-testid="calendar-entry-series-edit">{tl('content.cal.card.seriesEdit')}</Link></> : null}</span></p> : null}
    <EntryExtras entry={entry}/>
    {entry.accounts?.length ? <Accounts ctx={ctx} accounts={entry.accounts}/> : null}
    {!canWrite ? <p className="cal-card-viewer">{t('cal.card.viewer')}</p> : null}
    <div className="cal-card-actions">
      {/* round 2: ONE main button — an idea «Сделать пост», a post that waits «Одобрить и запланировать» (on the post: preview first), else
          «Открыть пост». Formats, «Разобрать заново», «Перенести», «Открыть в плане», copy and delete are under «⋯». */}
      <div className="cal-card-menu-row">
        {main === 'make'
          ? <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.makeHref(entry, (MAKE_AS as readonly string[]).includes(entry.format) ? entry.format as MakeAs : 'post')} prefetch={false} data-testid="calendar-entry-make">{tl("series.panel.make")}</Link>
          : main === 'approve'
            ? <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.hrefFor(entry)} prefetch={false} data-testid="calendar-entry-approve">{tl("series.go.one")}</Link>
            : entry.contentId
              ? <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.hrefFor(entry)} prefetch={false} data-testid="calendar-entry-open">{tl("series.panel.open")}</Link>
              : <Link className="cal-btn cal-btn-primary cal-card-main" href={ctx.hrefFor(entry)} prefetch={false}>{t(mainLabelKey({ status: entry.status, sub: entry.sub }))}</Link>}
        {/* round 3: «Разобрать заново» and the other idea items come from the one idea list of EntryMenu (= the plan's idea window) */}
        <EntryMenu ctx={ctx} entry={entry} onMove={movable ? onMove : null} showOpen={false} className="cal-icon-btn cal-card-more" planHref={plan}/>
      </div>
      {main === 'approve' ? <p className="cal-card-hint">{tl("series.panel.approveHint")}</p> : null}
      {/* round 9: an accepted idea without a post — the next step in words (a viewer sees it too: what has to happen for it to go out) */}
      {entry.kind === 'idea' && entry.format !== 'threads' ? <p className="cal-card-hint" data-testid="calendar-entry-idea-hint">{tl("content.cal.card.ideaHint")}</p> : null}
      {link && net ? <a className="cal-btn" href={link} target="_blank" rel="noopener noreferrer">{t('cal.act.openPost', { net })}</a> : null}
      {/* round 7: a Threads text is made and approved in «Лента Threads» — the panel says where, as «Список идей» does */}
      {entry.format === 'threads' ? <Link className="cal-btn" href={threadsHref(entry.threads?.week ?? day)} prefetch={false} data-testid="calendar-entry-threads">{tl("content.planList.openThreads")}</Link> : null}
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
