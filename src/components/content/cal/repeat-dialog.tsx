'use client';
/**
 * «Повторить на другие дни…» — one window for the calendar's «⋯» and the plan's idea window (round 4: the same idea menu in both).
 * The same picker as «Когда выйдет»: every week on the entry's weekday at its time, from the next week, four weeks by default.
 */
import { useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { t as tl } from '@/i18n';
import { WhenPicker, initialPlan, planCheck, planSpec, UNTIL_DEFAULT_DAYS, type WhenPlan } from '@/components/content/series/when-picker';
import { expandSeries, isoWeekday } from '@/lib/content/series/rule';

const plusDays = (ymd: string, n: number) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export function RepeatDialog({ target, title, start, onClose, onDone }: {
  target: { ideaId: string } | { postId: string }; title: string; start: { day: string; time: string };
  onClose: () => void; onDone: () => void;
}) {
  const [plan, setPlan] = useState<WhenPlan>(() => ({ ...initialPlan(null), mode: 'repeat', freq: 'weekly', byWeekday: [isoWeekday(start.day)], time: start.time, start: plusDays(start.day, 7), until: plusDays(start.day, 7 + UNTIL_DEFAULT_DAYS), dates: [plusDays(start.day, 7)] }));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const check = planCheck(plan);
  const go = async () => {
    const spec = planSpec(plan);
    const first = spec ? expandSeries(spec)[0] : null;
    if (!spec || !first) return;
    setBusy(true); setNote(null);
    try {
      const r = await fetch('/api/content/calendar/copy', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...target, action: 'copy', dates: [first.date], time: first.time, spec }) });
      const j = await r.json().catch(() => ({})) as { error?: string };
      if (!r.ok) { setNote(tl('content.cal.fail', { error: j.error ?? String(r.status) })); return; }
      onDone();
    } finally { setBusy(false); }
  };
  return (
    <Dialog open onClose={() => !busy && onClose()} persistent={busy} size="md" title={tl('series.copy.title', { title })} description={tl('series.copy.hint')}
      footer={<>
        <button type="button" className="btn-ghost min-h-[44px]" disabled={busy} onClick={onClose}>{tl('content.cal.copy.cancel')}</button>
        <button type="button" className="btn-primary min-h-[44px]" disabled={busy || !check.n || !!check.problem} data-testid="cal-copy-go" onClick={() => void go()}>{tl('series.copy.go', { n: check.n })}</button>
      </>}>
      <WhenPicker plan={plan} setPlan={setPlan} modes={['dates', 'repeat']} disabled={busy}/>
      {note ? <p className="mt-2 text-sm text-bad-text" role="alert">{note}</p> : null}
    </Dialog>
  );
}
