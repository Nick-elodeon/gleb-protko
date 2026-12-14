'use client';
import Link from 'next/link';
import { createContext, useContext } from 'react';
import type { PointerEventHandler, KeyboardEventHandler, MouseEventHandler, DragEventHandler, FocusEventHandler } from 'react';
import { ArrowUpRight, AtSign, Check, CircleCheck, Circle, Clapperboard, Clock, FileText, Image as ImageIcon, Images, Lock, LoaderCircle, Pencil, RectangleVertical, Repeat, TriangleAlert } from './cal-icons';
import { seriesLabel } from '@/components/content/series/series-text';
import { calText, titleLang, type CalKey, type CalVars } from '@/lib/content/cal/text';
import type { CalendarEntry, CalendarFormat, CalendarNetwork } from '@/lib/content/cal/types';
import type { EntryLanguage } from '@/lib/content/cal/text';
import { brandLabel, brandStyle, coverSrc, dotStatuses, entryTime, fullDay, kindKey, statusLabel } from './calendar-format';
import { t as tl } from '@/i18n';
import { useEntryProgress } from './use-generation-progress';

export type Translate = (key: CalKey, vars?: CalVars) => string;
export type ChipVariant = 'chip' | 'card' | 'row';
export type ChipHandlers = {
  onPointerDown?: PointerEventHandler<HTMLElement>; onKeyDown?: KeyboardEventHandler<HTMLElement>; onClick?: MouseEventHandler<HTMLElement>;
  onDragStart?: DragEventHandler<HTMLElement>; onBlur?: FocusEventHandler<HTMLElement>;
};

const FORMAT_ICON: Record<CalendarFormat, typeof Images> = { carousel: Images, story: RectangleVertical, photo: ImageIcon, post: FileText, reel: Clapperboard, threads: AtSign };
export function FormatIcon({ format, size = 14 }: { format: CalendarFormat; size?: number }) {
  const Icon = FORMAT_ICON[format] ?? Images;
  // round 7: the Threads mark is an «@» — its tooltip says «Threads», so «@ 09:00» is not read as «at 09:00»
  return format === 'threads'
    ? <span title="Threads" className="cal-format-wrap"><Icon aria-hidden="true" size={size} strokeWidth={2} className="cal-format"/></span>
    : <Icon aria-hidden="true" size={size} strokeWidth={2} className="cal-format"/>;
}

/** Round 7: the time on the card is a plan («план 18:00»: an idea, a Threads text not out yet, a post that waits without a booked time), not a publication. */
export const planTimeOf = (entry: Pick<CalendarEntry, 'kind' | 'planTime' | 'status'>): boolean =>
  entry.planTime === true || entry.kind === 'idea' || (entry.kind === 'threads' && entry.status !== 'published');

// round 2: «Th» read as nothing to the client — Threads is written out (its tile widens, cal.css)
const NET_LETTERS: Record<CalendarNetwork, string> = { instagram: 'IG', facebook: 'FB', threads: 'Threads' };
/** The network as a small tile, so it is a shape and a word and never only a colour. */
export function NetworkGlyph({ network }: { network: CalendarNetwork }) {
  return <span className="cal-net" data-net={network} aria-hidden="true">{NET_LETTERS[network]}</span>;
}

/**
 * The status as a shape and a colour (never colour alone): dashed empty circle (idea), spinner (being created), pencil (draft), filled dot (in review),
 * tick (approved), clock (scheduled), tick in a circle with an arrow (published), triangle (not published). The second line (publishing now,
 * not confirmed by the network, published not everywhere) rides on `data-sub` and keeps the shape of its status.
 */
export function StatusIcon({ entry }: { entry: Pick<CalendarEntry, 'status' | 'sub'> }) {
  const common = { 'aria-hidden': true as const, size: 14, strokeWidth: 2.2, className: 'cal-status', 'data-status': entry.status, 'data-sub': entry.sub };
  switch (entry.status) {
    case 'generating': return <LoaderCircle {...common} className="cal-status cal-spin"/>;
    case 'draft': return <Pencil {...common}/>;
    case 'review': return <span className="cal-status cal-status-dot" data-status="review" data-sub={entry.sub} aria-hidden="true"/>;
    case 'approved': return <Check {...common}/>;
    case 'scheduled': return <Clock {...common}/>;
    case 'published': return <span className="cal-status cal-status-pair" data-status="published" data-sub={entry.sub} aria-hidden="true"><CircleCheck size={14} strokeWidth={2.2}/><ArrowUpRight size={10} strokeWidth={2.4}/></span>;
    case 'failed': return <TriangleAlert {...common}/>;
    default: return <Circle {...common} size={10}/>;
  }
}

/** Up to three dots in the colours of the day's statuses, most important first, and «+N» for the rest (compact month, week strip). */
export function StatusDots({ entries, className }: { entries: readonly CalendarEntry[]; className: string }) {
  const { shown, more } = dotStatuses(entries);
  return <span className={className} aria-hidden="true">{shown.map((status) => <i key={status} data-status={status}/>)}{more > 0 ? <b className="cal-dots-more">+{more}</b> : null}</span>;
}

/** A network that is switched off for this entry: the chip shows a lock and the preview says what to connect. */
export const lockedNetwork = (entry: Pick<CalendarEntry, 'accounts'>): boolean => !!entry.accounts?.some((account) => account.state === 'failed' && /CONNECTION|REVOKED/.test(account.reason ?? ''));

/**
 * Stage 2: a post of a series carries ↻; its words («Серия: пн, ср 08:00») are the tooltip and part of the screen-reader name.
 * Round 9 (tester: a daily story filled every day and read as a duplicate): the mark says it in a word — «↻ повтор».
 */
export function SeriesMark({ entry }: { entry: Pick<CalendarEntry, 'series'> }) {
  if (!entry.series) return null;
  const label = seriesLabel(entry.series);
  return <span className="cal-series" title={label} data-testid="cal-series-mark"><Repeat aria-hidden="true" size={12} strokeWidth={2.2}/><span className="cal-series-word" aria-hidden="true">{tl('content.cal.chip.series')}</span><span className="cal-sr">{label}</span></span>;
}

/** Round 9: the calendar shows both businesses («Все»): each card names its own. */
export const BrandMarks = createContext(false);
export function BrandMark({ brand }: { brand: string }) {
  const on = useContext(BrandMarks);
  if (!on) return null;
  return <span className="cal-brand-mark" data-brand={brand} data-testid="cal-brand-mark">{brandLabel(brand)}</span>;
}

/** How far a carousel in the making is: a thin brand-coloured bar like the generation window's and the number (never a green bar). The label of the chip says the same in words. */
function MakingBar({ percent }: { percent: number }) {
  return <span className="cal-gen" aria-hidden="true"><span className="cal-gen-bar"><span style={{ width: `${Math.max(3, percent)}%` }}/></span><span className="cal-gen-pct">{percent}%</span></span>;
}

export type ChipProps = {
  entry: CalendarEntry; href: string; variant: ChipVariant; locale: EntryLanguage; zone: string; day: string;
  tabIndex?: number; dragging?: boolean; grabbed?: boolean; movable?: boolean; handlers?: ChipHandlers;
  onEnter?: (entry: CalendarEntry, el: HTMLElement) => void; onLeave?: () => void;
};

export function CalendarChip({ entry, href, variant, locale, zone, day, tabIndex, dragging, grabbed, movable, handlers, onEnter, onLeave }: ChipProps) {
  const t: Translate = (key, vars) => calText(locale, key, vars);
  const clockTime = entryTime(entry, zone, locale);
  // an idea put on an hour says it is a plan, not a post that is booked; round 7: so does a post that waits for approval without a time
  const plan = planTimeOf(entry);
  const time = clockTime && plan && !entry.threads ? t('cal.chip.plan', { time: clockTime }) : clockTime;
  // round 7: «@ 09:00» (the Threads mark) and «план 09:00» read alike — the time says which one it is
  const timeTip = clockTime ? t(plan ? 'cal.chip.planTip' : 'cal.chip.atTip') : undefined;
  const cover = coverSrc(entry.cover);
  const date = fullDay(locale, day);
  const live = useEntryProgress(entry.key);
  const percent = entry.status === 'generating' ? live : undefined;
  const state = percent === undefined ? statusLabel(t, entry) : `${statusLabel(t, entry)}, ${t('cal.a11y.progress', { n: percent })}`;
  const label = time
    ? t('cal.a11y.chip.time', { kind: t(kindKey(entry.kind)), title: entry.title, state, time, date })
    : t('cal.a11y.chip', { kind: t(kindKey(entry.kind)), title: entry.title, state, date });
  return <Link
    href={href} prefetch={false} draggable={false} tabIndex={tabIndex} aria-label={entry.series ? `${label}. ${seriesLabel(entry.series)}` : label} title={entry.series ? seriesLabel(entry.series) : undefined} aria-description={movable ? t('cal.kb.drag.aria', { title: entry.title }) : undefined} aria-keyshortcuts={movable ? 'Space' : undefined}
    className="cal-chip" data-variant={variant} data-status={entry.status} data-sub={entry.sub} data-series={entry.series ? '' : undefined} data-making={percent !== undefined ? '' : undefined} data-cal-entry={entry.key} data-movable={movable ? '' : undefined}
    data-dragging={dragging ? '' : undefined} data-grabbed={grabbed ? '' : undefined} style={brandStyle(entry.brand)}
    onPointerEnter={onEnter ? (event) => { if (event.pointerType === 'mouse') onEnter(entry, event.currentTarget); } : undefined} onPointerLeave={onLeave}
    {...handlers}>
    {variant === 'chip' ? <>
      <span className="cal-chip-meta">
        <FormatIcon format={entry.format} size={12}/>
        {time ? <span className="cal-chip-time" title={timeTip}>{time}</span> : null}
        <BrandMark brand={entry.brand}/>
        <span className="cal-chip-spacer"/>
        <SeriesMark entry={entry}/>
        {entry.networks.length ? <span className="cal-nets" aria-hidden="true">{entry.networks.map((network) => <NetworkGlyph key={network} network={network}/>)}</span> : null}
        {lockedNetwork(entry) ? <Lock aria-hidden="true" size={12} className="cal-lock"/> : null}
        <StatusIcon entry={entry}/>
      </span>
      <span className="cal-chip-title" lang={titleLang(entry.title)}>{entry.title}</span>
      {percent !== undefined ? <MakingBar percent={percent}/> : null}
    </> : <>
      {variant === 'card' && !cover
        // a card without a cover has no empty tile: a small format mark stands where the tile would
        ? <FormatIcon format={entry.format} size={14}/>
        // eslint-disable-next-line @next/next/no-img-element -- our own small cover from /api/media (?w=160), nothing to optimise
        : <span className="cal-thumb" aria-hidden="true">{cover ? <img src={cover} alt="" loading="lazy" decoding="async"/> : <FormatIcon format={entry.format} size={20}/>}</span>}
      <span className="cal-chip-main">
        {/* stage 2: every card says its format, the cover too (owner: «каждая карточка — название и формат») */}
        {time || cover ? <span className="cal-chip-time" title={timeTip}>{cover ? <FormatIcon format={entry.format} size={12}/> : null}{time ? <> {time}</> : null}</span> : null}
        <BrandMark brand={entry.brand}/>
        <span className="cal-chip-title" lang={titleLang(entry.title)}>{entry.title}</span>
        {percent !== undefined ? <MakingBar percent={percent}/> : null}
      </span>
      <SeriesMark entry={entry}/>
      {entry.networks.length ? <span className="cal-nets" aria-hidden="true">{entry.networks.map((network) => <NetworkGlyph key={network} network={network}/>)}</span> : null}
      {lockedNetwork(entry) ? <Lock aria-hidden="true" size={12} className="cal-lock"/> : null}
      <StatusIcon entry={entry}/>
    </>}
  </Link>;
}
