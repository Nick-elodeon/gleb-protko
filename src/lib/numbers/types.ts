/**
 * `Num`: a number that cannot be shown naked. `period` and `source` are required, so a screen that gets a `Num` can always print the second
 * line («06.11–19.11 · кабинеты Meta и Google · без НДС»). `value` is null when the number is unknown (no right, no data, too few leads).
 */
import type { NumRange } from "./period";
import { t } from "@/i18n";

export type NumUnit = "eur" | "count" | "pct" | "ratio";
export type NumPeriod = { from: string; to: string; label: string };

export type Num = {
  /** Cents for `eur`, a plain count for `count`. `null` = «нет данных / не показываем». */
  value: number | null;
  unit: NumUnit;
  period: NumPeriod;
  /** Where the number comes from, in owner's words: «Платежи в журнале». */
  source: string;
  /** Who it is about: businesses and the platform, e.g. `polar+homestory` or `meta`. */
  scope: string;
  /** Last day the data is current for (ads: the last synced day). */
  asOf?: string;
  parts?: Num[];
  /** Short caveat for the «?» (an estimate, an assumption, a reason for `null`). */
  caveat?: string;
  /** Why `value` is null. */
  reason?: string;
};

export const periodOf = (r: Pick<NumRange, "from" | "to" | "label">): NumPeriod => ({ from: r.from, to: r.to, label: r.label });
/** A snapshot («на 20.11»): one day. */
export const atDay = (d: string): NumPeriod => ({ from: d, to: d, label: t("numbers.atDay", { d: `${d.slice(8, 10)}.${d.slice(5, 7)}` }) });

export function num(n: Num): Num { return n; }

/** The second line under a number: period · source (· caveat). */
export const numCaption = (n: Pick<Num, "period" | "source">): string => `${n.period.label} · ${n.source}`;

/** Comparable = same period and same scope; a price made of two incomparable numbers is not made. */
export const comparable = (a: Num, b: Num) => a.period.from === b.period.from && a.period.to === b.period.to && a.scope === b.scope;
