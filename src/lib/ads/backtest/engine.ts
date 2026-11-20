/**
 * Backtest паузы рекламы (03-spec §7.4, §7.5 P1): «что сказало бы правило по данным ТОЛЬКО до этой даты и что случилось дальше».
 * Чистая часть: без базы и часов. Правила — настоящие (`evaluateAll` каталога G1/G2/M6 и вердикты `judgeAll`), а не копия порогов.
 *
 * Как считаем:
 *   1. Для каждой даты D прошлого собираем вход правил из строк с датой СТРОГО ДО D (`visibleInput`: единственное место,
 *      где история обрезается; будущее в правила не попадает физически). Цель цены заявки — та, что действовала на D.
 *   2. Правило сказало «паузу» → одно срабатывание на объект (после него 14 дней молчим: объект уже «на паузе»).
 *      Живой ли объект: он тратил вчера или позавчера (мёртвые не считаем).
 *   3. Итог через 7 дней (D … D+6) смотрит в будущее и живёт отдельно (`outcomeOf`):
 *        «хуже»      за неделю появилась хотя бы одна заявка (CRM или платформа): пауза отрезала бы работающее;
 *        «выключили» траты прекратились сами (последние 3 дня недели без расхода): владелец сделал то же;
 *        «верно»     расход шёл дальше без единой заявки и не меньше половины цены заявки: пауза сэкономила бы этот расход;
 *        «неясно»    расход почти не шёл и заявок нет: проверить нечем;
 *        «ждём»      неделя ещё не прошла: в счёт не входит.
 *   4. Метрики: n — случаи с итогом; precision — верно + выключили из n (неясное в числитель не идёт);
 *      worse_rate — «хуже» среди тех, где итог ясен (верно + выключили + хуже); would_have_saved — расход недели у «верно».
 */
import type { Business } from "../../db/schema";
import type { AdInput, CampaignInput, DayRow, Evaluation, RuleInput } from "../../marketing/cards/types";
import { evaluateAll } from "../../marketing/cards/engine";
import { RULES } from "../../marketing/rules/catalog";
import { dayShift } from "../../marketing/period";
import { judgeAll, medianCplCents, type AdUnit } from "../verdicts";

/** Версия расчёта: меняется вместе с определениями выше (кэш старой версии не показываем). */
export const BACKTEST_VERSION = 1;
export const HORIZON_DAYS = 7;
export const COOLDOWN_DAYS = 14;
/** Расход недели меньше этой доли цены заявки: итог «неясно» (заявок ждать было не с чего). */
export const MIN_AFTER_SPEND_MULT = 0.5;
/** Минимум для строки владельцу: меньше — честное «пока мало истории». */
export const MIN_CASES = 10;
export const MIN_HISTORY_DAYS = 60;

export type PauseRule = "G2" | "M6" | "verdict";
export type Outcome = "right" | "stopped" | "worse" | "unclear" | "pending";

export type HistCampaign = {
  platform: "meta" | "google"; id: string; name: string;
  days: DayRow[]; crmLeads: { date: string; n: number }[];
  /** С какого дня владелец подтвердил трекинг / появилась заявка с формы Meta (детерминированная связь). */
  confirmedFrom: string | null; deterministicFrom: string | null;
};
export type HistAd = { adId: string; adName: string; adsetId: string | null; campaignId: string; days: DayRow[] };
export type History = {
  business: Business;
  campaigns: HistCampaign[]; ads: HistAd[];
  /** Цели цены заявки по датам вступления в силу, по возрастанию. */
  targets: { from: string; cents: number | null }[];
  lastDataDay: string | null;
  firstDataDay: string | null;
};

export type PauseCase = {
  date: string; rule: PauseRule; platform: "meta" | "google"; level: "campaign" | "ad"; objectId: string; name: string;
  windowSpendCents: number; refCplCents: number;
  outcome: Outcome; spendAfterCents: number; leadsAfter: number; savedCents: number;
};

export type PauseBacktest = {
  version: number; business: Business; from: string | null; to: string | null; historyDays: number; horizonDays: number;
  /** Была ли хоть какая-то цель цены заявки (без неё G2/M6 молчат; вердикт идёт от середины). */
  targetKnown: boolean;
  n: number; right: number; stopped: number; worse: number; unclear: number; pending: number;
  precision: number | null; worseRate: number | null; wouldHaveSavedCents: number; lostLeads: number;
  byRule: Record<PauseRule, { n: number; correct: number; worse: number }>;
  /** Последние случаи (для проверки глазами), не больше 60. */
  cases: PauseCase[];
};

const targetAt = (h: Pick<History, "targets">, day: string): number | null => {
  let v: number | null = null;
  for (const t of h.targets) { if (t.from <= day) v = t.cents; else break; }
  return v;
};

const sumSpend = (rows: DayRow[], from: string, to: string) => rows.reduce((a, r) => (r.date >= from && r.date <= to ? a + r.spendCents : a), 0);
const sumLeads = (rows: DayRow[], from: string, to: string) => rows.reduce((a, r) => (r.date >= from && r.date <= to ? a + r.leads : a), 0);
const sumCrm = (rows: { date: string; n: number }[], from: string, to: string) => rows.reduce((a, r) => (r.date >= from && r.date <= to ? a + r.n : a), 0);

/**
 * Вход правил на день `today` только из строк до него: даты `[today-28, today-1]` (как в живом `loadRuleInput`).
 * ЕДИНСТВЕННОЕ место, где история режется по дате.
 */
export function visibleInput(h: History, today: string): RuleInput {
  const last = dayShift(today, -1), from28 = dayShift(today, -28), from14 = dayShift(today, -14);
  const campaigns: CampaignInput[] = [];
  for (const c of h.campaigns) {
    const days = c.days.filter((d) => d.date >= from28 && d.date <= last);
    if (!days.length) continue;
    campaigns.push({
      platform: c.platform, id: c.id, name: c.name, days,
      crmLeads: c.crmLeads.filter((d) => d.date >= from28 && d.date <= last),
      // консервативно: без подтверждения трекинга и без «зелёного» здоровья вывод «0 заявок» не делаем
      tracking: c.confirmedFrom && c.confirmedFrom <= today ? "confirmed" : c.deterministicFrom && c.deterministicFrom <= today ? "deterministic" : "unconfirmed",
    });
  }
  const ads: AdInput[] = [];
  for (const a of h.ads) {
    const days = a.days.filter((d) => d.date >= from14 && d.date <= last).map((d) => ({ ...d, frequency: null }));
    if (days.length) ads.push({ adId: a.adId, adName: a.adName, adsetId: a.adsetId, campaignId: a.campaignId, days });
  }
  const t = targetAt(h, today);
  return {
    business: h.business, today,
    targets: { cplCents: t, monthlyBudgetCents: null, budgetAssumed: true, dailyCapCents: null },
    campaigns, ads,
    month: { spentMtdCents: 0, dayOfMonth: Number(today.slice(8, 10)), daysInMonth: 30, daysElapsed: Number(today.slice(8, 10)) - 1 },
    health: { level: "unknown" },
    lastDataDay: last,
  };
}

/** Только правила паузы: G1 (мало данных гасит остальное), G2, M6 — через настоящий `evaluateAll`. */
const PAUSE_ONLY: Record<string, { enabled: boolean }> = Object.fromEntries(RULES.map((r) => [r.key, { enabled: ["G1", "G2", "M6"].includes(r.key) }]));
export type Evaluate = (input: RuleInput) => Evaluation;
export const defaultEvaluate: Evaluate = (input) => evaluateAll(input, PAUSE_ONLY);

type Pending = { rule: PauseRule; platform: "meta" | "google"; level: "campaign" | "ad"; objectId: string; name: string; windowSpendCents: number; refCplCents: number };

/** Вердикты «не работает» без заявок на день `today`: те же `judgeAll`, что видит владелец, по видимым строкам. */
function verdictPauses(input: RuleInput, h: History): Pending[] {
  const from = dayShift(input.today, -14), to = dayShift(input.today, -1);
  const units: AdUnit[] = [];
  const campName = new Map(input.campaigns.map((c) => [c.id, c.name]));
  for (const a of input.ads) units.push({ id: a.adId, name: a.adName, campaignName: campName.get(a.campaignId) ?? "", platform: "meta", business: h.business, groupKey: `${a.campaignId}:${a.adsetId ?? ""}`, days: a.days });
  for (const c of input.campaigns) if (c.platform === "google") units.push({ id: c.id, name: c.name, campaignName: c.name, platform: "google", business: h.business, groupKey: `google:${c.id}`, days: c.days.filter((d) => d.date >= from && d.date <= to) });
  const owner = input.targets.cplCents;
  const out: Pending[] = [];
  const rows = owner
    ? judgeAll(units, { today: input.today, targetCents: owner, targetSource: "owner", windowDays: 14 }).map((r) => ({ r, ref: owner }))
    : (["meta", "google"] as const).flatMap((p) => {
      const part = units.filter((u) => u.platform === p);
      const med = part.length ? medianCplCents(part, from, to) : null;
      return judgeAll(part, { today: input.today, targetCents: med, targetSource: med ? "median" : "owner", windowDays: 14 }).map((r) => ({ r, ref: med ?? 0 }));
    });
  for (const { r, ref } of rows) {
    const v = r.verdict;
    // «не работает» = правило M6 или «красный» (см. `judgeUnit`); нужны только те, где заявок нет совсем
    if ((v.rule !== "M6" && v.rule !== "red") || v.leads > 0 || v.spendCents <= 0 || !ref) continue;
    out.push({ rule: v.rule === "M6" ? "M6" : "verdict", platform: r.platform, level: r.platform === "meta" ? "ad" : "campaign", objectId: r.id, name: r.name, windowSpendCents: v.spendCents, refCplCents: ref });
  }
  return out;
}

/** Что сказали бы правила паузы на день `today` по данным до него. Чистая функция входа. */
export function pausesOn(h: History, today: string, evaluate: Evaluate = defaultEvaluate): Pending[] {
  const input = visibleInput(h, today);
  const found = new Map<string, Pending>();
  const ref = input.targets.cplCents;
  const add = (p: Pending) => { const k = `${p.platform}:${p.level}:${p.objectId}`; if (!found.has(k)) found.set(k, p); };
  // порядок = приоритет при совпадении: G2, M6 (настоящие карточки), затем вердикт
  const ev = evaluate(input);
  for (const c of ev.cards) {
    if (c.proposal.kind !== "pause" || (c.ruleKey !== "G2" && c.ruleKey !== "M6")) continue;
    if (c.evidence.sufficiency !== "enough") continue;
    const spend = Number(c.evidence.facts.find((f) => f.key === "spend")?.value ?? 0);
    add({ rule: c.ruleKey, platform: c.objectPlatform === "google" ? "google" : "meta", level: c.ruleKey === "G2" ? "campaign" : "ad", objectId: c.objectId, name: c.objectName, windowSpendCents: spend, refCplCents: ref ?? 0 });
  }
  for (const p of verdictPauses(input, h)) add(p);
  return [...found.values()];
}

type Obj = { days: DayRow[]; crm: { date: string; n: number }[] };
function findObj(h: History, p: Pick<Pending, "level" | "platform" | "objectId">): Obj | null {
  if (p.level === "ad") { const a = h.ads.find((x) => x.adId === p.objectId); return a ? { days: a.days, crm: [] } : null; }
  const c = h.campaigns.find((x) => x.platform === p.platform && x.id === p.objectId);
  return c ? { days: c.days, crm: c.crmLeads } : null;
}

/** Итог через неделю: смотрит в будущее после `date` (это и есть проверка правила). */
export function outcomeOf(h: History, p: Pick<Pending, "level" | "platform" | "objectId" | "refCplCents">, date: string): Pick<PauseCase, "outcome" | "spendAfterCents" | "leadsAfter" | "savedCents"> {
  const end = dayShift(date, HORIZON_DAYS - 1);
  if (!h.lastDataDay || h.lastDataDay < end) return { outcome: "pending", spendAfterCents: 0, leadsAfter: 0, savedCents: 0 };
  const o = findObj(h, p);
  const spend = o ? sumSpend(o.days, date, end) : 0;
  const leads = o ? sumLeads(o.days, date, end) + sumCrm(o.crm, date, end) : 0;
  if (leads > 0) return { outcome: "worse", spendAfterCents: spend, leadsAfter: leads, savedCents: 0 };
  if (!o || sumSpend(o.days, dayShift(end, -2), end) === 0) return { outcome: "stopped", spendAfterCents: spend, leadsAfter: 0, savedCents: 0 };
  if (spend >= p.refCplCents * MIN_AFTER_SPEND_MULT) return { outcome: "right", spendAfterCents: spend, leadsAfter: 0, savedCents: spend };
  return { outcome: "unclear", spendAfterCents: spend, leadsAfter: 0, savedCents: 0 };
}

/** Метрики по списку случаев. Чистая функция (тесты на синтетике с известным ответом). */
export function metricsOf(cases: Pick<PauseCase, "rule" | "outcome" | "savedCents" | "leadsAfter">[]) {
  const c = { right: 0, stopped: 0, worse: 0, unclear: 0, pending: 0 };
  let saved = 0, lost = 0;
  const byRule: PauseBacktest["byRule"] = { G2: { n: 0, correct: 0, worse: 0 }, M6: { n: 0, correct: 0, worse: 0 }, verdict: { n: 0, correct: 0, worse: 0 } };
  for (const x of cases) {
    c[x.outcome]++;
    if (x.outcome === "pending") continue;
    saved += x.savedCents; if (x.outcome === "worse") lost += x.leadsAfter;
    const b = byRule[x.rule]; b.n++; if (x.outcome === "right" || x.outcome === "stopped") b.correct++; if (x.outcome === "worse") b.worse++;
  }
  const n = c.right + c.stopped + c.worse + c.unclear;
  const decided = c.right + c.stopped + c.worse;
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return {
    ...c, n, precision: n ? r3((c.right + c.stopped) / n) : null, worseRate: decided ? r3(c.worse / decided) : null,
    wouldHaveSavedCents: saved, lostLeads: lost, byRule,
  };
}

/**
 * Прогон по всем датам истории. Начинаем через 7 дней после первых данных: раньше окно правил (G1: не меньше 7 дней) пусто.
 * Даты, для которых неделя после ещё не прошла, дают «ждём» и в n не входят.
 */
export function runPauseBacktest(h: History, opts: { from?: string; to?: string; evaluate?: Evaluate } = {}): PauseBacktest {
  const first = h.firstDataDay, last = h.lastDataDay;
  const empty: PauseBacktest = {
    version: BACKTEST_VERSION, business: h.business, from: first, to: last, historyDays: 0, horizonDays: HORIZON_DAYS, targetKnown: h.targets.some((t) => t.cents != null),
    ...metricsOf([]), cases: [],
  };
  if (!first || !last) return empty;
  const start = opts.from && opts.from > dayShift(first, 7) ? opts.from : dayShift(first, 7);
  const stop = opts.to && opts.to < last ? opts.to : last;
  const fired = new Map<string, string>();
  const cases: PauseCase[] = [];
  for (let d = start; d <= stop; d = dayShift(d, 1)) {
    for (const p of pausesOn(h, d, opts.evaluate)) {
      const key = `${p.platform}:${p.level}:${p.objectId}`;
      const prev = fired.get(key);
      if (prev && d < dayShift(prev, COOLDOWN_DAYS)) continue;
      // объект ещё жив: тратил вчера или позавчера (по данным до D)
      const o = findObj(h, p);
      if (!o || sumSpend(o.days, dayShift(d, -2), dayShift(d, -1)) <= 0) continue;
      fired.set(key, d);
      cases.push({ date: d, rule: p.rule, platform: p.platform, level: p.level, objectId: p.objectId, name: p.name, windowSpendCents: p.windowSpendCents, refCplCents: p.refCplCents, ...outcomeOf(h, p, d) });
    }
  }
  const m = metricsOf(cases);
  const historyDays = Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000) + 1;
  return { version: BACKTEST_VERSION, business: h.business, from: first, to: last, historyDays, horizonDays: HORIZON_DAYS, targetKnown: h.targets.some((t) => t.cents != null), ...m, cases: cases.slice(-60) };
}

/** Свести отчёты по бизнесам в один (суммы; цифры точности пересчитываются из сумм). */
export function combine(reports: PauseBacktest[]): Omit<PauseBacktest, "business" | "cases" | "from" | "to"> & { from: string | null; to: string | null } {
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const sum = (k: "right" | "stopped" | "worse" | "unclear" | "pending" | "wouldHaveSavedCents" | "lostLeads") => reports.reduce((a, r) => a + r[k], 0);
  const right = sum("right"), stopped = sum("stopped"), worse = sum("worse"), unclear = sum("unclear");
  const n = right + stopped + worse + unclear, decided = right + stopped + worse;
  const byRule: PauseBacktest["byRule"] = { G2: { n: 0, correct: 0, worse: 0 }, M6: { n: 0, correct: 0, worse: 0 }, verdict: { n: 0, correct: 0, worse: 0 } };
  for (const r of reports) for (const k of ["G2", "M6", "verdict"] as const) { byRule[k].n += r.byRule[k].n; byRule[k].correct += r.byRule[k].correct; byRule[k].worse += r.byRule[k].worse; }
  const froms = reports.map((r) => r.from).filter((x): x is string => !!x).sort(), tos = reports.map((r) => r.to).filter((x): x is string => !!x).sort();
  return {
    version: BACKTEST_VERSION, from: froms[0] ?? null, to: tos.at(-1) ?? null, historyDays: Math.max(0, ...reports.map((r) => r.historyDays)), horizonDays: HORIZON_DAYS,
    targetKnown: reports.some((r) => r.targetKnown), n, right, stopped, worse, unclear, pending: sum("pending"),
    precision: n ? r3((right + stopped) / n) : null, worseRate: decided ? r3(worse / decided) : null, wouldHaveSavedCents: sum("wouldHaveSavedCents"), lostLeads: sum("lostLeads"), byRule,
  };
}

