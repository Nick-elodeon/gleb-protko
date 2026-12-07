'use client';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Translate } from './calendar-chip';
import { longDay } from './calendar-format';
import { UNDO_MS, type MoveNotice, type MoveUndo } from './use-calendar-moves';
import type { EntryLanguage } from '@/lib/content/cal/text';

/**
 * «Перенесено на 12 декабря · Вернуть» for eight seconds, with a thin accent bar that runs down (never green), or the reason a move did not happen.
 * Solid, above the bottom bar on a phone. The text is React text, never HTML.
 * The eight seconds stand still while the pointer is over the toast or the focus is in it (WCAG 2.2.1), and «Вернуть» is one key away from anywhere on the
 * page: Alt+Z puts the focus on it (the toast sits at the end of the page, a long way for Tab).
 */
export function MoveToast({ t, locale, notice, undo, onUndo, onClear, onHold }: {
  t: Translate; locale: EntryLanguage; notice: MoveNotice | null; undo: MoveUndo | null; onUndo: () => void; onClear: () => void; onHold?: (held: boolean) => void;
}) {
  if (typeof document === 'undefined') return null;
  // The live region stays mounted and only its content changes: a region inserted together with its text is often not read out.
  return createPortal(<div className="cal-toast-live" role="status" aria-live="polite">
    {notice ? <ToastBody t={t} locale={locale} notice={notice} undo={undo} onUndo={onUndo} onClear={onClear} onHold={onHold}/> : null}
  </div>, document.body);
}

/** Mounted only while there is something to say: leaving the page takes the hover and the focus along, so a pause never stays behind. */
function ToastBody({ t, locale, notice, undo, onUndo, onClear, onHold }: {
  t: Translate; locale: EntryLanguage; notice: MoveNotice; undo: MoveUndo | null; onUndo: () => void; onClear: () => void; onHold?: (held: boolean) => void;
}) {
  const clear = useRef(onClear);
  const hold = useRef(onHold);
  useEffect(() => { clear.current = onClear; hold.current = onHold; });
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const held = hover || focus;
  const left = useRef(UNDO_MS);
  const startedAt = useRef(0);
  const undoButton = useRef<HTMLButtonElement>(null);

  // a new notice has its eight seconds; the same notice keeps what is left of them across a pause
  useEffect(() => { left.current = UNDO_MS; }, [notice]);
  useEffect(() => {
    if (held) return;
    startedAt.current = Date.now();
    const timer = setTimeout(() => clear.current(), left.current);
    return () => { clearTimeout(timer); left.current = Math.max(0, left.current - (Date.now() - startedAt.current)); };
  }, [notice, held]);
  useEffect(() => { hold.current?.(held); }, [held]);
  useEffect(() => () => hold.current?.(false), []);

  const canUndo = notice.tone === 'ok' && notice.key === 'cal.move.toast' && !!undo;
  useEffect(() => {
    if (!canUndo) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'KeyZ' || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      undoButton.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [canUndo]);

  const text = t(notice.key, notice.day ? { date: longDay(locale, notice.day) } : undefined);
  return <div className="cal-toast" role={notice.tone === 'error' ? 'alert' : undefined} data-tone={notice.tone} data-paused={held ? '' : undefined} data-testid="calendar-toast" data-cal-layer
    onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)} onFocus={() => setFocus(true)} onBlur={() => setFocus(false)}>
    <span className="cal-toast-text">{text}</span>
    {canUndo ? <button type="button" ref={undoButton} className="cal-toast-undo" aria-keyshortcuts="Alt+Z" title="Alt+Z" onClick={onUndo}>{t('cal.move.undo')}</button> : null}
    {canUndo && undo ? <span className="cal-toast-bar" key={undo.startedAt} style={{ animationDuration: `${UNDO_MS}ms` }} aria-hidden="true"/> : null}
  </div>;
}
