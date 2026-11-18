/**
 * Period and comparison of the «Маркетинг» screens (12-ux-screens §1.3, §3.2): `p` = 7d | 14d | 30d | mtd (default 14d),
 * `cmp` = prev | off (default prev), `src` = crm | acct (default crm). Defaults are not written to the URL. «Сегодня» is excluded
 * (the data of today is incomplete): every period ends yesterday, the label says «по вчера включительно».
 * Pure: no clock, no database.
 */
export const PERIOD_KEYS = ["7d", "14d", "30d", "mtd"] as const;
export type PeriodKey = (typeof PERIOD_KEYS)[number];
export type CompareKey = "prev" | "off";
export type SrcKey = "crm" | "acct";

export const PERIOD_LABEL: Record<PeriodKey, string> = { "7d": "7 дней", "14d": "14 дней", "30d": "30 дней", mtd: "С начала месяца" };
export const DEFAULT_PERIOD: PeriodKey = "14d";

export const dayShift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
export const eachDay = (from: string, to: string): string[] => Array.from({ length: Math.max(0, daysBetween(from, to)) }, (_, i) => dayShift(from, i));

export type MarketingParams = { p: PeriodKey; cmp: CompareKey; src: SrcKey };
export type Range = { from: string; to: string; days: number };
export type ResolvedPeriod = MarketingParams & { range: Range; prev: Range | null; label: string };

export function parseParams(sp: { p?: string | string[]; cmp?: string | string[]; src?: string | string[] } = {}): MarketingParams {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const p = (PERIOD_KEYS as readonly string[]).includes(one(sp.p) ?? "") ? (one(sp.p) as PeriodKey) : DEFAULT_PERIOD;
  const cmp: CompareKey = one(sp.cmp) === "off" ? "off" : "prev";
  const src: SrcKey = one(sp.src) === "acct" ? "acct" : "crm";
  return { p, cmp, src };
}

/** `today` is a Riga calendar day (YYYY-MM-DD). */
export function resolvePeriod(params: MarketingParams, today: string): ResolvedPeriod {
  const to = dayShift(today, -1);
  let from: string;
  if (params.p === "mtd") {
    const first = `${today.slice(0, 7)}-01`;
    from = first > to ? to : first; // the 1st of a month: «yesterday» is the whole previous day, one day is shown
  } else from = dayShift(to, -(parseInt(params.p, 10) - 1));
  const days = daysBetween(from, to);
  const range = { from, to, days };
  const prev = params.cmp === "off" ? null : { from: dayShift(from, -days), to: dayShift(from, -1), days };
  return { ...params, range, prev, label: `${PERIOD_LABEL[params.p]}, по вчера включительно` };
}

/** Query string of a view: only non-default values, `biz` first. */
export function paramsQuery(biz: string, v: Partial<MarketingParams>, extra: Record<string, string | undefined> = {}): string {
  const q = new URLSearchParams();
  if (biz) q.set("biz", biz);
  if (v.p && v.p !== DEFAULT_PERIOD) q.set("p", v.p);
  if (v.cmp && v.cmp !== "prev") q.set("cmp", v.cmp);
  if (v.src && v.src !== "crm") q.set("src", v.src);
  for (const [k, x] of Object.entries(extra)) if (x) q.set(k, x);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Delta of two numbers: `null` when the base is too small to say anything (12-ux §3.2: no «+300 %» on noise). */
export function delta(cur: number, prev: number, minBase = 1): { abs: number; pct: number | null } | null {
  if (prev < minBase && cur < minBase) return null;
  return { abs: cur - prev, pct: prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null };
}
