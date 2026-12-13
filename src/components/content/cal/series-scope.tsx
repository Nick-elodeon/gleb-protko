'use client';
/**
 * Stage 2: «Перенести» / «Удалить» of a post of a series — «Только эту · Эту и следующие · Всю серию», each with the number of posts it changes
 * (from the server: made posts that may change + days not made yet). Posts already out are never touched. Deleting is soft: the Library
 * «Отменить» brings a post back. Moving one post is the usual day move; moving «эту и следующие» / «всю серию» sets a new time of day.
 */
import { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { t as tl } from '@/i18n';
import { api, errorMessage } from '@/lib/api-client';
import type { CalendarEntry } from '@/lib/content/cal/types';
import type { ViewCtx } from './view-context';

type Scope = 'one' | 'following' | 'all';
type Info = { counts: Record<Scope, number>; series: { time: string } };

export function SeriesScopeDialog({ ctx, entry, postId, action, onClose, onMoveOne }: {
  ctx: ViewCtx; entry: CalendarEntry; postId: string; action: 'move' | 'delete'; onClose: () => void;
  /** «Только эту» of «Перенести»: the usual day move (null where the view has none: the person drags the card). */
  onMoveOne: (() => void) | null;
}) {
  const [info, setInfo] = useState<Info | null>(null);
  const [scope, setScope] = useState<Scope>('one');
  const [time, setTime] = useState(entry.series?.time ?? '08:00');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<Info>(`/api/posts/${postId}/series`).then((r) => { if (alive) { setInfo(r); setTime(r.series.time); } }).catch((e) => alive && setErr(errorMessage(e)));
    return () => { alive = false; };
  }, [postId]);
  const n = info?.counts[scope] ?? 0;
  const go = async () => {
    if (action === 'move' && scope === 'one') { onMoveOne?.(); return; }
    setBusy(true); setErr(null);
    try {
      await api(`/api/posts/${postId}/series`, { method: 'POST', body: action === 'delete' ? { action: 'delete', scope } : { action: 'retime', scope, time } });
      ctx.reload();
      onClose();
    } catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  const title = action === 'delete' ? tl("series.scope.title.delete", { title: entry.title }) : tl("series.scope.title.move", { title: entry.title });
  const label = action === 'delete' ? tl("series.delete.go", { n }) : scope === 'one' ? tl("series.move.pickDay") : tl("series.move.go", { n });
  return <Dialog open onClose={() => !busy && onClose()} persistent={busy} size="sm" title={title}
    footer={<>
      <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={onClose}>{ctx.t('cal.copy.cancel')}</button>
      <button type="button" className={action === 'delete' ? 'btn-danger min-h-[44px]' : 'btn-primary min-h-[44px]'} data-testid="series-scope-go"
        disabled={busy || !info || (action === 'delete' && !n) || (action === 'move' && scope === 'one' && !onMoveOne) || (action === 'move' && scope !== 'one' && !n)} onClick={() => void go()}>{label}</button>
    </>}>
    <fieldset className="space-y-2" data-testid="series-scope">
      <legend className="label">{tl("series.scope.label")}</legend>
      {!info && !err ? <p className="text-sm text-muted" role="status">{tl("series.loading")}</p> : null}
      {(['one', 'following', 'all'] as const).map((s) => <label key={s} className="flex min-h-[44px] cursor-pointer items-center gap-3 rounded-xl border border-line px-3 py-2 text-sm">
        <input type="radio" name="series-scope" className="h-5 w-5" checked={scope === s} onChange={() => setScope(s)} disabled={busy}/>
        <span className="flex-1 font-semibold">{s === 'one' ? tl("series.scope.one") : s === 'following' ? tl("series.scope.following") : tl("series.scope.all")}</span>
        {info ? <span className="text-muted" data-scope-count={s}>{tl("series.scope.count", { n: info.counts[s] })}</span> : null}
      </label>)}
    </fieldset>
    {action === 'move' && scope === 'one' ? <p className="mt-2 text-xs text-muted">{tl("series.move.oneHint")}</p> : null}
    {action === 'move' && scope !== 'one' ? <label className="mt-3 block text-sm"><span className="label">{tl("series.move.time")}</span>
      <input type="time" className="input" value={time} onChange={(e) => e.target.value && setTime(e.target.value)} disabled={busy}/></label> : null}
    <p className="mt-3 text-xs text-muted">{tl("series.scope.published")}</p>
    {err ? <p className="mt-2 text-sm text-bad-text" role="alert">{err}</p> : null}
  </Dialog>;
}
