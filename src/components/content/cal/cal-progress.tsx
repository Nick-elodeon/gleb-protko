'use client';

/** The calendar's loading line: a thin moving bar with the phase and a hint (shown only when the answer takes longer than a moment). */
export function BrandProgress({ phase, hint, testId, compact }: { phase: string; hint?: string; testId?: string; compact?: boolean }) {
  return <div className="cal-loading" data-compact={compact ? '' : undefined} role="status" data-testid={testId}>
    <span className="cal-loading-bar" aria-hidden="true"><i/></span>
    <strong>{phase}</strong>
    {hint ? <span className="cal-loading-hint">{hint}</span> : null}
  </div>;
}
