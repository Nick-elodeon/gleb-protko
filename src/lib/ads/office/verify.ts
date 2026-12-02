/**
 * Pure: the numbers an action cites must be in the facts the office read. A model may round («12 %» for 12,4) but may not invent:
 * a cited number is accepted when a number of the facts is within rounding of it; small whole numbers (0..10: «3 ключа», «топ-5»)
 * are counting words and always pass. Evidence lines with an unknown number are dropped; an action left without a checked number
 * goes to `unverified` (shown apart, never as advice).
 */
import type { Evidence, OfficeAction } from "./types";

/** «1 234,56 €» → [1234.56]; «−12,5 %» → [12.5]; dates «2026-11-18» are skipped (the facts name days as text). */
export function numbersIn(text: string): number[] {
  const clean = text.replace(/\d{4}-\d{2}-\d{2}/gu, " ").replace(/(\d)[\s  ](?=\d{3}(?!\d))/gu, "$1");
  return (clean.match(/\d+(?:[.,]\d+)?/gu) ?? []).map((n) => Number(n.replace(",", "."))).filter((n) => Number.isFinite(n));
}

export function factNumbers(facts: unknown): number[] {
  const out = new Set<number>();
  const walk = (v: unknown) => {
    if (typeof v === "number" && Number.isFinite(v)) { out.add(Math.abs(v)); return; }
    if (typeof v === "string") { for (const n of numbersIn(v)) out.add(n); return; }
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(facts);
  return [...out].sort((a, b) => a - b);
}

/** Is `n` one of the facts, allowing the rounding a person would do (to the whole number, to one decimal, 1 % of the value)? */
export function known(n: number, facts: number[]): boolean {
  if (Number.isInteger(n) && n >= 0 && n <= 10) return true;
  const tol = Math.max(0.051, Math.abs(n) * 0.01, Number.isInteger(n) ? 0.5 : 0);
  // binary search for the nearest fact
  let lo = 0, hi = facts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (Math.abs(facts[mid] - n) <= tol) return true;
    if (facts[mid] < n) lo = mid + 1; else hi = mid - 1;
  }
  return false;
}

export function evidenceOk(e: Evidence, facts: number[]): "ok" | "bad" | "no_numbers" {
  const ns = numbersIn(e.value);
  if (!ns.length) return "no_numbers";
  return ns.every((n) => known(n, facts)) ? "ok" : "bad";
}

/** Splits the actions into checked ones (renumbered by priority) and the ones without a checked number. */
export function verifyActions(actions: OfficeAction[], facts: unknown): { actions: OfficeAction[]; unverified: OfficeAction[] } {
  const nums = factNumbers(facts);
  const ok: OfficeAction[] = [], bad: OfficeAction[] = [];
  for (const a of actions) {
    const keep: Evidence[] = [], dropped: Evidence[] = [];
    let checked = 0;
    for (const e of a.evidence) {
      const r = evidenceOk(e, nums);
      if (r === "bad") dropped.push(e); else { keep.push(e); if (r === "ok") checked++; }
    }
    const out: OfficeAction = { ...a, evidence: keep, dropped, verified: checked > 0 };
    (checked > 0 ? ok : bad).push(out);
  }
  ok.sort((x, y) => x.priority - y.priority);
  ok.forEach((x, i) => { x.priority = i + 1; });
  return { actions: ok, unverified: bad };
}
