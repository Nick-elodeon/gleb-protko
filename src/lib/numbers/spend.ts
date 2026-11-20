/**
 * «Потрачено на рекламу» (03-spec §5.2). ONE definition: `ads_daily_v where in_totals` (Meta + Google, as in the cabinet, WITHOUT VAT; file rows
 * only for days without API data, B2) plus the manual Google entries for days the API does not cover. Nobody else sums ad money for a screen.
 * The gross cost (with VAT) is a separate call and always carries the «допущение 21 %» caveat until the accountant answers.
 */
import type { AdsScope } from "../ads/repo";
import { adsLastDay, adsTotals } from "../ads/repo";
import { manualSpendInRange } from "../marketing/manual-spend";
import type { NumRange } from "./period";
import { periodOf, type Num } from "./types";

export const ASSUMED_VAT_PCT = 21;
export const scopeKey = (s: AdsScope): string => [...s.biz].sort().join("+") + (s.unassigned ? "+unassigned" : "") || "none";

export type AdSpend = Num & { parts: [Num, Num] };

/** Meta, Google and the sum. `parts[0]` = Meta, `parts[1]` = Google (manual Google entries included). */
export async function adSpend(scope: AdsScope, range: NumRange, opts: { vat?: "net" | "gross"; vatPct?: number } = {}): Promise<AdSpend> {
  const key = scopeKey(scope);
  const [meta, google, last, ...manual] = await Promise.all([
    adsTotals(scope, range.from, range.to, "meta"), adsTotals(scope, range.from, range.to, "google"), adsLastDay(scope),
    ...scope.biz.map((b) => manualSpendInRange(b, "google", range.from, range.to)),
  ]);
  const manualCents = manual.reduce((a, m) => a + m.spendCents, 0);
  const gross = opts.vat === "gross";
  const k = gross ? 1 + (opts.vatPct ?? ASSUMED_VAT_PCT) / 100 : 1;
  const f = (c: number) => Math.round(c * k);
  const src = gross ? `кабинеты Meta и Google, с НДС (допущение ${opts.vatPct ?? ASSUMED_VAT_PCT} %)` : "кабинеты Meta и Google, без НДС";
  const mk = (value: number, source: string, scopeSuffix: string): Num => ({ value: f(value), unit: "eur", period: periodOf(range), source, scope: `${key}:${scopeSuffix}`, asOf: last.lastDay ?? undefined });
  const m = mk(meta.spendCents, gross ? "кабинет Meta, с НДС (допущение)" : "кабинет Meta, без НДС", "meta");
  const g = mk(google.spendCents + manualCents, gross ? "кабинет Google, с НДС (допущение)" : "кабинет Google, без НДС", "google");
  return {
    value: (m.value ?? 0) + (g.value ?? 0), unit: "eur", period: periodOf(range), source: src, scope: key, asOf: last.lastDay ?? undefined, parts: [m, g],
    caveat: gross ? "Расход кабинета плюс НДС по допущению, пока бухгалтер не подтвердил, возмещается ли НДС." : undefined,
  };
}
