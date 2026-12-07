'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { UNDO_MS } from './use-calendar-moves';
import type { Translate } from './calendar-chip';
import type { ReadyNotice } from './use-calendar';

/**
 * «Карусель готова · Открыть» (CAL-2 K7): a carousel that was being made became a draft or a review while the calendar was open.
 * Solid, the same look and the same eight seconds as the move toast; the time stands still while the pointer or the focus is on it (WCAG 2.2.1).
 * The live region stays mounted and only its content changes, so a screen reader announces it.
 */
export function ReadyToast({ t, notice, href, onClear }: { t: Translate; notice: ReadyNotice | null; href: string; onClear: () => void }) {
  if (typeof document === 'undefined') return null;
  return createPortal(<div className="cal-toast-live" role="status" aria-live="polite" data-toast="ready">
    {notice ? <Body t={t} notice={notice} href={href} onClear={onClear}/> : null}
  </div>, document.body);
}

function Body({ t, notice, href, onClear }: { t: Translate; notice: ReadyNotice; href: string; onClear: () => void }) {
  const clear = useRef(onClear);
  useEffect(() => { clear.current = onClear; });
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const held = hover || focus;
  const left = useRef(UNDO_MS);
  const startedAt = useRef(0);
  useEffect(() => { left.current = UNDO_MS; }, [notice]);
  useEffect(() => {
    if (held) return;
    startedAt.current = Date.now();
    const timer = setTimeout(() => clear.current(), left.current);
    return () => { clearTimeout(timer); left.current = Math.max(0, left.current - (Date.now() - startedAt.current)); };
  }, [notice, held]);
  const video = notice.entry.format === 'reel';
  return <div className="cal-toast" data-tone="ok" data-toast="ready" data-paused={held ? '' : undefined} data-testid="calendar-ready-toast" data-cal-layer
    onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}>
    <span className="cal-toast-text" aria-hidden="true">{t(video ? 'cal.toast.ready.video' : 'cal.toast.ready.carousel')}</span>
    <span className="cal-sr">{t('cal.a11y.ready', { title: notice.title })}</span>
    <Link className="cal-toast-undo" href={href} prefetch={false} aria-label={`${t('cal.act.open')}: ${notice.title}`}>{t('cal.act.open')}</Link>
    <span className="cal-toast-bar" key={notice.key} style={{ animationDuration: `${UNDO_MS}ms` }} aria-hidden="true"/>
  </div>;
}
