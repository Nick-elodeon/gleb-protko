"use client";
/**
 * «Было → станет» (M3-7, `12` §3.6): only the changed rows, the new value bold with a delta chip; a budget row can be edited with the
 * allowed range under it (±20 % per step) — out of range the confirm button is blocked (the server checks again). Budgets are shown
 * «€ в день» and «≈ € в месяц».
 */
import { useId, useState } from "react";
import { checkBudgetEdit, perDayPerMonth } from "@/lib/ads/actions/model";

export type BeforeAfterProps = {
  rows: [string, string][];
  /** Editable daily budget (cents): current and proposed. */
  budget?: { currentCents: number; valueCents: number } | null;
  notes?: string[];
  onBudgetChange?: (cents: number, ok: boolean) => void;
};

const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",").replace(",00", "")} €`;

export function BeforeAfter({ rows, budget, notes = [], onBudgetChange }: BeforeAfterProps) {
  const id = useId();
  const [value, setValue] = useState(budget ? String(budget.valueCents / 100) : "");
  const cents = Math.round(Number(value.replace(",", ".")) * 100);
  const check = budget ? checkBudgetEdit(budget.currentCents, cents) : null;
  return (
    <div className="space-y-2" data-testid="before-after">
      <table className="w-full text-sm">
        <caption className="sr-only">Было и станет</caption>
        <tbody>
          {rows.map(([k, v]) => {
            const [b, a] = v.split(" → ");
            return (
              <tr key={k} className="border-b border-line last:border-0">
                <th scope="row" className="py-1.5 pr-3 text-left font-normal text-muted">{k}</th>
                <td className="py-1.5">{a !== undefined ? <><span>{b}</span> <span aria-hidden>→</span><span className="sr-only">станет</span> <strong>{a}</strong></> : <strong>{v}</strong>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {budget && check && (
        <div>
          <label htmlFor={id} className="text-sm font-semibold">Новый бюджет, € в день</label>
          <input id={id} inputMode="decimal" className="input mt-1 w-full min-h-[44px]" value={value} aria-describedby={`${id}-hint`} aria-invalid={!check.ok}
            onChange={(e) => { setValue(e.target.value); const c = Math.round(Number(e.target.value.replace(",", ".")) * 100); onBudgetChange?.(c, checkBudgetEdit(budget.currentCents, c).ok); }} />
          <p id={`${id}-hint`} className={check.ok ? "mt-1 text-xs text-muted" : "mt-1 text-xs text-bad-text"} role={check.ok ? undefined : "alert"}>
            {check.ok ? `${eur(cents)} в день, ${perDayPerMonth(cents).month} в месяц. ${check.hint}` : check.hint}
          </p>
        </div>
      )}
      {notes.length > 0 && <ul className="list-disc pl-5 text-xs text-muted">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </div>
  );
}
