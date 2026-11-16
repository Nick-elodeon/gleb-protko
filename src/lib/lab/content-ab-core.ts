/**
 * A/B идей контента в Лаборатории: чистая часть (без базы и времени «сейчас»). Вердикт считает код, не модель.
 *
 * Два поста: A — «как обычно» (контроль), B — «новое» (одно изменение: крюк, обложка, пресет, длина, время, формат).
 * Метрика берётся из статистики постов Instagram (`media_insights`): охват или доля от охвата (сохранения, поделились, вовлечённость).
 * «Работает» = B лучше A; «Не работает» = B хуже A; иначе «Пока неясно». До минимума данных вердикта нет вообще:
 * малые выборки не объявляются причинностью (правило SA для рекламы). Одно сравнение двух постов — наблюдение, не закон:
 * время, день недели и случайность влияют на охват, это сказано в итоге.
 */
import { TRUST_WORD, VERDICT_WORD, plural, type Trust, type VerdictResult } from "./verdict";

export const AB_METRICS = {
  reach: { label: "Охват", key: "ig.reach", rate: false, hint: "сколько людей увидели пост" },
  save_rate: { label: "Сохранения на охват", key: "ig.save_rate", rate: true, hint: "какая доля увидевших сохранила пост" },
  share_rate: { label: "Репосты на охват", key: "ig.share_rate", rate: true, hint: "какая доля увидевших поделилась" },
  engagement_rate: { label: "Вовлечённость на охват", key: "ig.engagement_rate", rate: true, hint: "лайки, комментарии, сохранения и репосты на охват" },
} as const;
export type AbMetric = keyof typeof AB_METRICS;
export const AB_METRIC_KEYS = Object.keys(AB_METRICS) as AbMetric[];

export const AB_CHANGES = {
  hook: "Крюк (первая строка)", cover: "Обложка", preset: "Пресет оформления", length: "Длина (слайдов)", time: "Время публикации", format: "Формат", caption: "Подпись", other: "Другое",
} as const;
export type AbChange = keyof typeof AB_CHANGES;

export const AB_DEFAULTS = { minLift: 0.2, minReach: { rate: 500, count: 300 }, minDays: 3, z: 1.645, zHigh: 2.326, extendDays: 7 } as const;

export type AbConfig = { metric: AbMetric; minLift: number; minReach: number; minDays: number };
export type AbVariant = { value: number | null; /** охват — знаменатель доли */ n: number; days: number };

export const abDefaults = (metric: AbMetric): AbConfig => ({ metric, minLift: AB_DEFAULTS.minLift, minReach: AB_METRICS[metric].rate ? AB_DEFAULTS.minReach.rate : AB_DEFAULTS.minReach.count, minDays: AB_DEFAULTS.minDays });

/** Значение метрики по итогам поста (чистая формула). */
export function metricOf(metric: AbMetric, ins: { reach: number; saves: number; shares: number; interactions: number }): { value: number; n: number } {
  const reach = Math.max(0, ins.reach);
  switch (metric) {
    case "reach": return { value: reach, n: reach };
    case "save_rate": return { value: reach > 0 ? ins.saves / reach : 0, n: reach };
    case "share_rate": return { value: reach > 0 ? ins.shares / reach : 0, n: reach };
    case "engagement_rate": return { value: reach > 0 ? Math.min(1, ins.interactions / reach) : 0, n: reach };
  }
}

const pct = (v: number, d = 1) => `${new Intl.NumberFormat("ru-RU", { maximumFractionDigits: d }).format(v * 100)} %`;
const cnt = (v: number) => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }).format(v);
export const abValueText = (metric: AbMetric, v: number | null) => (v === null ? "—" : AB_METRICS[metric].rate ? pct(v, 2) : cnt(v));

/** z двух долей (с общей долей в знаменателе). null — если считать нечего. */
export function twoProportionZ(kA: number, nA: number, kB: number, nB: number): number | null {
  if (nA <= 0 || nB <= 0) return null;
  const p = (kA + kB) / (nA + nB);
  const se = Math.sqrt(p * (1 - p) * (1 / nA + 1 / nB));
  if (!(se > 0)) return null;
  return (kB / nB - kA / nA) / se;
}

export type AbVerdict = VerdictResult & { winner: "A" | "B" | null; lift: number | null; z: number | null };

export const AB_RULE_TEXT = (c: AbConfig) =>
  `B лучше A минимум на ${Math.round(c.minLift * 100)} %${AB_METRICS[c.metric].rate ? " и разница не случайна (уверенность 90 %)" : ""}; данных не меньше ${c.minDays} ${plural(c.minDays, ["день", "дня", "дней"])} и охвата ${cnt(c.minReach)} у каждого поста; иначе продлеваем на ${AB_DEFAULTS.extendDays} дней`;

export function contentAbVerdict(a: AbVariant | null, b: AbVariant | null, cfg: AbConfig, opts: { finished?: boolean } = {}): AbVerdict {
  const m = AB_METRICS[cfg.metric];
  const gates = { daysHave: Math.min(a?.days ?? 0, b?.days ?? 0), daysNeed: cfg.minDays, nHave: Math.floor(Math.min(a?.n ?? 0, b?.n ?? 0)), nNeed: cfg.minReach, elapsed: Math.max(a?.days ?? 0, b?.days ?? 0) };
  const base = {
    was: a?.value ?? null, now: b?.value ?? null, wasText: abValueText(cfg.metric, a?.value ?? null), nowText: abValueText(cfg.metric, b?.value ?? null),
    gates, ruleText: AB_RULE_TEXT(cfg),
  };
  const make = (verdict: AbVerdict["verdict"], reason: string, extra: Partial<AbVerdict> = {}): AbVerdict => {
    const trust: Trust = extra.trust ?? "low";
    return { verdict, word: VERDICT_WORD[verdict], reason, headline: `${VERDICT_WORD[verdict]}${reason ? ` — ${reason}` : ""}`, need: null, trust, trustWord: TRUST_WORD[trust], p: null, winner: null, lift: null, z: null, ...base, ...extra };
  };
  if (!a || !b || a.n <= 0 || b.n <= 0) {
    if (opts.finished) return make("no_data", "статистика постов не пришла. Проверьте, что оба поста опубликованы и Instagram подключён");
    return make("unclear", "ждём статистику обоих постов", { need: { days: cfg.minDays, n: cfg.minReach, extend: false } });
  }
  const daysNeed = Math.max(0, cfg.minDays - gates.daysHave);
  const nNeed = Math.max(0, Math.ceil(cfg.minReach - Math.min(a.n, b.n)));
  if (daysNeed > 0 || nNeed > 0) {
    const parts: string[] = [];
    if (daysNeed > 0) parts.push(`${daysNeed} ${plural(daysNeed, ["день", "дня", "дней"])}`);
    if (nNeed > 0) parts.push(`охвата ${cnt(nNeed)}`);
    return make("unclear", `нужно ещё ${parts.join(" и ")}`, { need: { days: daysNeed, n: nNeed, extend: false }, trust: "low" });
  }
  const av = a.value ?? 0, bv = b.value ?? 0;
  const lift = av > 0 ? (bv - av) / av : bv > 0 ? Infinity : 0;
  let z: number | null = null;
  let sure = true;
  if (m.rate) {
    z = twoProportionZ(Math.round(av * a.n), a.n, Math.round(bv * b.n), b.n);
    sure = z !== null && Math.abs(z) >= AB_DEFAULTS.z;
  }
  const liftText = Number.isFinite(lift) ? `${lift >= 0 ? "+" : "−"}${Math.round(Math.abs(lift) * 100)} %` : "A почти без результата";
  const trust: Trust = m.rate ? (z !== null && Math.abs(z) >= AB_DEFAULTS.zHigh ? "high" : sure ? "ok" : "low") : Math.abs(lift) >= cfg.minLift * 2 ? "ok" : "low";
  const extra = { lift: Number.isFinite(lift) ? lift : null, z, trust } as const;
  if (sure && lift >= cfg.minLift) return make("works", `B лучше A: ${base.nowText} против ${base.wasText} (${liftText})`, { ...extra, winner: "B" });
  if (sure && lift <= -cfg.minLift) return make("doesnt", `B хуже A: ${base.nowText} против ${base.wasText} (${liftText})`, { ...extra, winner: "A" });
  const why = !sure ? "разница в пределах случайного" : "разница меньше порога";
  return make("unclear", `${why}: B ${base.nowText}, A ${base.wasText} (${liftText}). ${opts.finished ? `Продлить ещё на ${AB_DEFAULTS.extendDays} дней` : "Ждём конца срока"}`, { ...extra, need: opts.finished ? { days: AB_DEFAULTS.extendDays, n: 0, extend: true } : null });
}

/** Что записать в урок по итогам теста: правило одной фразой + доказательства. Только для «Работает»/«Не работает». */
export function lessonFromAb(input: { change: AbChange; changeNote: string; metric: AbMetric; verdict: AbVerdict }): { rule: string; evidence: Record<string, unknown> } | null {
  const { verdict: v } = input;
  if (v.verdict !== "works" && v.verdict !== "doesnt") return null;
  const m = AB_METRICS[input.metric];
  const what = input.changeNote.trim() || AB_CHANGES[input.change].toLowerCase();
  const rule = v.verdict === "works"
    ? `Пробуйте чаще: ${what} (в тесте дало «${m.label.toLowerCase()}» ${v.nowText} против ${v.wasText})`
    : `Не повторяйте без причины: ${what} (в тесте «${m.label.toLowerCase()}» ${v.nowText} против ${v.wasText})`;
  return { rule: rule.slice(0, 300), evidence: { source: "lab_content_ab", change: input.change, metric: input.metric, was: v.wasText, now: v.nowText, lift: v.lift, trust: v.trust } };
}
