'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { titleLang, type CalKey } from '@/lib/content/cal/text';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { StatusKey } from '@/lib/content/cal/status';
import type { EntryLanguage } from '@/lib/content/cal/text';
import { FormatIcon, lockedNetwork, NetworkGlyph, StatusIcon, type Translate } from './calendar-chip';
import { coverSrc, entryTime, fullDay, statusName } from './calendar-format';
import { failureLine, subLine } from './entry-status-text';

export const PREVIEW_OPEN_MS = 400;
export const PREVIEW_CLOSE_MS = 150;
const CARD_W = 280, CARD_H = 250, GAP = 6;
/** What a press on the card does, by status (a post the network did not confirm opens the publication, there is nothing to change). */
const HINT: Record<StatusKey, CalKey> = {
  idea: 'cal.tip.hint.idea', generating: 'cal.tip.hint.generating', draft: 'cal.tip.hint.material', review: 'cal.tip.hint.review', approved: 'cal.tip.hint.approved',
  scheduled: 'cal.tip.hint.scheduled', published: 'cal.tip.hint.published', failed: 'cal.tip.hint.failed',
};
export type PreviewState = { entry: CalendarEntry; rect: { left: number; top: number; right: number; bottom: number } };

/** A solid card after 400 ms over a chip; it closes 150 ms after the pointer leaves the chip and the card. A touch never opens it. */
export function useChipPreview(disabled: boolean) {
  const [state, setState] = useState<PreviewState | null>(null);
  const open = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const close = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const anchor = useRef<HTMLElement | null>(null);
  useEffect(() => () => { clearTimeout(open.current); clearTimeout(close.current); }, []);
  const enter = useCallback((entry: CalendarEntry, el: HTMLElement) => {
    clearTimeout(close.current); clearTimeout(open.current);
    open.current = setTimeout(() => {
      // The chip can be re-mounted in another cell (a move) before the timer fires: a detached node has a zero rect and never gets pointerleave.
      if (!el.isConnected) return;
      const r = el.getBoundingClientRect();
      anchor.current = el;
      setState({ entry, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
    }, PREVIEW_OPEN_MS);
  }, []);
  const leave = useCallback(() => {
    clearTimeout(open.current); clearTimeout(close.current);
    close.current = setTimeout(() => setState(null), PREVIEW_CLOSE_MS);
  }, []);
  const keep = useCallback(() => { clearTimeout(close.current); }, []);
  const hide = useCallback(() => { clearTimeout(open.current); clearTimeout(close.current); anchor.current = null; setState(null); }, []);
  const shown = state !== null;
  useEffect(() => {
    // Any press outside the card (the start of a drag, a click) closes it; and if the chip under it disappears, so does the card.
    // A press on the card itself is kept: the card is a link and must survive until its click.
    const press = (event: Event) => { if (event.target instanceof Element && event.target.closest('.cal-preview')) return; hide(); };
    document.addEventListener('pointerdown', press, true);
    const watch = shown ? setInterval(() => { if (anchor.current && !anchor.current.isConnected) hide(); }, 100) : undefined;
    return () => { document.removeEventListener('pointerdown', press, true); clearInterval(watch); };
  }, [shown, hide]);
  return { state: disabled ? null : state, enter, leave, keep, hide };
}

export function ChipPreview({ state, href, t, locale, zone, day, onKeep, onLeave }: {
  state: PreviewState; href: string; t: Translate; locale: EntryLanguage; zone: string; day: string; onKeep: () => void; onLeave: () => void;
}) {
  const { entry, rect } = state;
  const cover = coverSrc(entry.cover);
  const time = entryTime(entry, zone, locale);
  const below = rect.bottom + GAP + CARD_H < window.innerHeight || rect.top - GAP - CARD_H < 0;
  const top = below ? rect.bottom + GAP : rect.top - GAP - CARD_H;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - CARD_W - 8));
  const hint = t(entry.sub === 'unconfirmed' ? 'cal.tip.hint.unconfirmed' : HINT[entry.status]);
  const sub = subLine(t, entry);
  const why = failureLine(t, entry);
  const lockedNet = lockedNetwork(entry) ? entry.accounts?.find((account) => account.state === 'failed')?.provider : undefined;
    return createPortal(<Link href={href} prefetch={false} tabIndex={-1} aria-hidden="true" className="cal-preview" style={{ left, top }} data-testid="calendar-preview" data-cal-layer onPointerEnter={onKeep} onPointerLeave={onLeave}>
    {/* eslint-disable-next-line @next/next/no-img-element -- our own small cover from /api/media (?w=160), nothing to optimise */}
    <span className="cal-preview-cover">{cover ? <img src={cover} alt="" decoding="async"/> : <FormatIcon format={entry.format} size={28}/>}</span>
    <span className="cal-preview-title" lang={titleLang(entry.title)}>{entry.title}</span>
    <span className="cal-preview-meta">
      {entry.networks.map((network) => <NetworkGlyph key={network} network={network}/>)}
      <span className="cal-preview-state"><StatusIcon entry={entry}/>{statusName(t, entry)}</span>
      <span>{time ? `${fullDay(locale, day)}, ${time}` : fullDay(locale, day)}</span>
    </span>
    {sub ? <span className="cal-preview-sub">{sub}</span> : null}
    {why ? <span className="cal-preview-why">{why}</span> : null}
    {lockedNet === 'instagram' || lockedNet === 'facebook' || lockedNet === 'threads' ? <span className="cal-preview-why">{t('cal.tip.locked', { net: t(`cal.net.${lockedNet}`) })}</span> : null}
    <span className="cal-preview-hint">{hint}</span>
  </Link>, document.body);
}
