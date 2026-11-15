/**
 * Вердикт лаборатории считает КОД, не модель и не человек (SPEC §4.7, DECISIONS D-39).
 * Простой порог «решения заранее» + beta-binomial для долей; до минимума дней и наблюдений вердикт — только
 * «Пока неясно — нужно ещё N». Никаких p-value, MDE и доверительных интервалов на экране.
 *
 * Чистый модуль (ни базы, ни времени «сейчас»): `today` приходит снаружи. Клиентские компоненты импортируют только его.
 */
import type { MetricAgg, MetricUnit } from "../metrics/registry";

export type VerdictCode = "works" | "doesnt" | "unclear" | "no_data";
export type SuccessRule = { op: "gte" | "lte"; value: number };
export type StopRule = { op: "lt" | "gt"; value: number };
export type Trust = "low" | "ok" | "high";

export type VerdictMetric = {
  key: string; label: string; unit: MetricUnit; direction: "up" | "down"; agg: MetricAgg; min_n: number; min_days: number;
};
export type MeasurementRow = { day: string; value: number; n?: number | null; excluded?: boolean; source?: "auto" | "manual"; variant?: string };

export type VerdictInput = {
  metric: VerdictMetric;
  baseline: number | null;
  successRule: SuccessRule | null;
  stopRule: StopRule | null;
  durationDays: number | null;
  /** YYYY-MM-DD (Riga) when the test went live. */
  startedDay: string | null;
  today: string;
  rows: MeasurementRow[];
  /** The term is over or the test was finished early: «ждать ещё» becomes «продлить». */
  finished?: boolean;
};

export type VerdictResult = {
  verdict: VerdictCode;
  /** «Работает» / «Не работает» / «Пока неясно» / «Данные не пришли». */
  word: string;
  /** One sentence: why this word and what is missing. */
  reason: string;
  /** Word and reason in one line, as shown on the card. */
  headline: string;
  need: { days: number; n: number; extend: boolean } | null;
  was: number | null;
  now: number | null;
  wasText: string;
  nowText: string;
  trust: Trust;
  trustWord: string;
  gates: { daysHave: number; daysNeed: number; nHave: number; nNeed: number; elapsed: number };
  /** «Работает при ≥ 6 в неделю» — the rule written before the start. */
  ruleText: string;
  /** Posterior probability that the rule is met (shares only); internal, never shown as a number. */
  p: number | null;
};

export const VERDICT_WORD: Record<VerdictCode, string> = { works: "Работает", doesnt: "Не работает", unclear: "Пока неясно", no_data: "Данные не пришли" };
export const TRUST_WORD: Record<Trust, string> = { low: "Мало данных", ok: "Похоже на правду", high: "Уверенно" };

const CONFIDENT = 0.9;

// ------------------------------------------------------------------ small helpers

export function plural(n: number, forms: [string, string, string]): string {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return forms[2];
  if (b > 1 && b < 5) return forms[1];
  if (b === 1) return forms[0];
  return forms[2];
}

/** Days between two YYYY-MM-DD dates (b − a). */
export function dayDiff(a: string, b: string): number {
  const t = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((t(b) - t(a)) / 86_400_000);
}

const num = (x: number, d = 1) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: d }).format(x);

/** Value in words for the metric: «4,5 в неделю», «35 %», «1 200 € в неделю». */
export function fmtMetricValue(m: Pick<VerdictMetric, "unit" | "agg">, v: number | null): string {
  if (v === null || Number.isNaN(v)) return "—";
  const perWeek = m.agg === "sum" ? " в неделю" : "";
  if (m.unit === "eur") return `${num(v, Number.isInteger(v) ? 0 : 2)} €${perWeek}`;
  if (m.unit === "ratio") return `${num(v * 100, 1)} %`;
  if (m.unit === "minutes") return `${num(v, 0)} мин`;
  return `${num(v, 1)}${perWeek}`;
}

export function ruleText(m: Pick<VerdictMetric, "unit" | "agg">, rule: SuccessRule | null, stop: StopRule | null): string {
  if (!rule) return "Критерий успеха не задан";
  const sym = (op: string) => ({ gte: "≥", lte: "≤", lt: "<", gt: ">" } as Record<string, string>)[op];
  let s = `успех ${sym(rule.op)} ${fmtMetricValue(m, rule.value)}`;
  if (stop) s += `; ${sym(stop.op)} ${fmtMetricValue(m, stop.value)} — убираем`;
  return `${s}; иначе продлеваем на 7 дней`;
}

// ------------------------------------------------------------------ beta-binomial

function lgamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x, tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const cj of c) ser += cj / ++y;
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function betacf(a: number, b: number, x: number): number {
  const FPMIN = 1e-30;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1, d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 3e-12) break;
  }
  return h;
}

/** Regularised incomplete beta I_x(a, b) = P(X ≤ x) for X ~ Beta(a, b). */
export function betaCdf(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (bt * betacf(a, b, x)) / a : 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/** P(share ≥ θ) (or ≤ θ) given k successes in N trials, flat prior Beta(1, 1). */
export function probShare(k: number, N: number, op: "gte" | "lte" | "gt" | "lt", theta: number): number {
  const a = 1 + k, b = 1 + Math.max(0, N - k);
  const below = betaCdf(theta, a, b);
  return op === "gte" || op === "gt" ? 1 - below : below;
}

// ------------------------------------------------------------------ aggregation

/** One value per day: a hand-typed number replaces the automatic one; excluded days drop out. */
export function collapseDays(rows: MeasurementRow[]): { day: string; value: number; n: number }[] {
  const by = new Map<string, MeasurementRow>();
  for (const r of rows) {
    if (r.excluded || (r.variant && r.variant !== "all")) continue;
    const cur = by.get(r.day);
    if (!cur || (r.source === "manual" && cur.source !== "manual")) by.set(r.day, r);
  }
  return [...by.values()].sort((a, b) => a.day.localeCompare(b.day)).map((r) => ({ day: r.day, value: Number(r.value), n: r.n ?? 0 }));
}

export type Aggregate = { value: number | null; days: number; nObs: number; k: number; N: number };

/** Fold days into one number the way the metric catalog says (sum → pace per week, ratio → pooled share, snapshot → last day). */
export function aggregate(m: Pick<VerdictMetric, "agg" | "unit">, rows: MeasurementRow[]): Aggregate {
  const days = collapseDays(rows);
  if (!days.length) return { value: null, days: 0, nObs: 0, k: 0, N: 0 };
  if (m.agg === "snapshot") return { value: days[days.length - 1].value, days: days.length, nObs: days.length, k: 0, N: 0 };
  if (m.agg === "ratio") {
    const N = days.reduce((s, d) => s + d.n, 0);
    const k = days.reduce((s, d) => s + d.value * d.n, 0);
    return { value: N > 0 ? k / N : null, days: days.length, nObs: N, k, N };
  }
  const total = days.reduce((s, d) => s + d.value, 0);
  return { value: (total / days.length) * 7, days: days.length, nObs: total, k: 0, N: 0 };
}

// ------------------------------------------------------------------ verdict

const successMet = (r: SuccessRule, v: number) => (r.op === "gte" ? v >= r.value : v <= r.value);
const stopHit = (r: StopRule, v: number) => (r.op === "lt" ? v < r.value : v > r.value);

export function computeVerdict(inp: VerdictInput): VerdictResult {
  const m = inp.metric;
  const agg = aggregate(m, inp.rows);
  const elapsed = inp.startedDay ? Math.max(0, dayDiff(inp.startedDay, inp.today)) : 0;
  const daysNeed = Math.max(0, m.min_days - agg.days);
  const nNeed = Math.max(0, Math.ceil(m.min_n - agg.nObs));
  const gates = { daysHave: agg.days, daysNeed: m.min_days, nHave: Math.floor(agg.nObs), nNeed: m.min_n, elapsed };
  const rt = ruleText(m, inp.successRule, inp.stopRule);
  const was = inp.baseline;
  const base = { was, wasText: fmtMetricValue(m, was), nowText: fmtMetricValue(m, agg.value), now: agg.value, gates, ruleText: rt };
  const make = (verdict: VerdictCode, reason: string, extra: Partial<VerdictResult> = {}): VerdictResult => {
    const trust = extra.trust ?? "low";
    return {
      verdict, word: VERDICT_WORD[verdict], reason, headline: `${VERDICT_WORD[verdict]}${reason ? ` — ${reason}` : ""}`,
      need: null, trust, trustWord: TRUST_WORD[trust], p: null, ...base, ...extra,
    };
  };

  // 1. nothing measured
  if (agg.days === 0) {
    if (elapsed >= m.min_days || inp.finished) return make("no_data", "в «Данных» пусто. Внесите числа вручную или подождите ночного расчёта", { need: null });
    return make("unclear", `нужно ещё ${m.min_days} ${plural(m.min_days, ["день", "дня", "дней"])}`, { need: { days: m.min_days, n: m.min_n, extend: false } });
  }

  // 2. minimum of days and observations: no verdict before it, ever
  if (daysNeed > 0 || nNeed > 0) {
    const parts: string[] = [];
    if (daysNeed > 0) parts.push(`${daysNeed} ${plural(daysNeed, ["день", "дня", "дней"])}`);
    if (nNeed > 0) parts.push(`${nNeed} ${plural(nNeed, ["наблюдение", "наблюдения", "наблюдений"])}`);
    return make("unclear", `нужно ещё ${parts.join(" и ")}`, { need: { days: daysNeed, n: nNeed, extend: false }, trust: "low" });
  }

  // 3. the rule written before the start
  if (!inp.successRule || agg.value === null) return make("unclear", "не задан критерий успеха", { trust: "low" });
  const v = agg.value;
  const share = m.unit === "ratio" && m.agg === "ratio";
  let works: boolean, doesnt: boolean, p: number | null = null;
  if (share) {
    const pS = probShare(agg.k, agg.N, inp.successRule.op, inp.successRule.value);
    const pStop = inp.stopRule ? probShare(agg.k, agg.N, inp.stopRule.op, inp.stopRule.value) : 0;
    works = pS >= CONFIDENT;
    doesnt = !works && pStop >= CONFIDENT;
    p = works ? pS : doesnt ? pStop : pS;
  } else {
    works = successMet(inp.successRule, v);
    doesnt = !works && !!inp.stopRule && stopHit(inp.stopRule, v);
  }
  const trust: Trust = share
    ? (p !== null && p >= CONFIDENT ? "high" : "ok")
    : agg.days >= (inp.durationDays ?? m.min_days) && agg.nObs >= m.min_n * 2 ? "high" : "ok";
  if (works) return make("works", `${fmtMetricValue(m, v)}, ${rt.split(";")[0]}`, { trust, p });
  if (doesnt) return make("doesnt", `${fmtMetricValue(m, v)}, это ниже границы «убираем»`, { trust, p });

  // between the lines: wait until the term, then extend by a week
  const left = Math.max(0, (inp.durationDays ?? 0) - elapsed);
  if (!inp.finished && left > 0) {
    return make("unclear", `${fmtMetricValue(m, v)}: пока между «успех» и «убираем», ещё ${left} ${plural(left, ["день", "дня", "дней"])} теста`, { need: { days: left, n: 0, extend: false }, trust: "ok", p });
  }
  return make("unclear", `${fmtMetricValue(m, v)}: между «успех» и «убираем». Продлить ещё на 7 дней`, { need: { days: 7, n: 0, extend: true }, trust: "ok", p });
}
