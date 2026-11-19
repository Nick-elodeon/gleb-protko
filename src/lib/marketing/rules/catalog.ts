/**
 * Rule catalogue v1 (MARKETING-PLAN H.2): G1–G7, G9, G12, M1, M4–M6. Code, not AI (D-04); thresholds are parameters
 * (`marketing_rule_params`), the defaults are here. Every rule has a minimum of data: below it there is NO card, only «Наблюдаем»
 * (1.4). G2/G3 conclude from the CRM only through the guards (`guards.ts`, `13` P1-7).
 * Pure: `evaluate(input, params)` → `{ cards, watches }`.
 */
import type { Business } from "../../db/schema";
import type { Candidate, CampaignInput, RuleDef, RuleInput, RuleParams, Watch } from "../cards/types";
import { dayShift } from "../period";
import { guardConfidence, guardDecision } from "./guards";
import { GOOGLE_RULES } from "./google";
import { COMPETITOR_RULES } from "./competitors";
import { clicksWord, eur, lastDays, leadsWord, median, monthly, series14, sumCrm, sumRows } from "./helpers";

const BIZ_NAME: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };

type Ev = Candidate["evidence"];
const evidence = (input: RuleInput, c: CampaignInput | null, facts: Ev["facts"], window: { from: string; to: string }, sufficiency: Ev["sufficiency"] = "enough"): Ev =>
  ({ window, facts, sufficiency, ...(c ? { series: series14(c, input.today) } : {}) });

const campaignBase = (c: CampaignInput) => ({ objectPlatform: c.platform, objectId: c.id, objectName: c.name });
const businessBase = (b: Business) => ({ objectPlatform: "meta", objectId: "business", objectName: BIZ_NAME[b] });

const money = (spendCents: number, extra: Partial<Ev["facts"][number]> = {}) => ({ key: "spend", label: "Потрачено", value: spendCents, unit: "cents" as const, money: true, ...extra });

// ------------------------------------------------------------------ G1 «Мало данных» (not a card: a status that filters the others)

export function enoughData(spendCents: number, clicks: number, tCpa: number, p: RuleParams): boolean {
  return spendCents >= p.minSpendMult * tCpa && clicks >= p.minClicks;
}
export function lowDataText(c: CampaignInput, win: { spendCents: number; clicks: number; leads: number }, tCpa: number, p: RuleParams): string {
  return `Наблюдаем: данных мало (потрачено ${eur(win.spendCents)}, ${leadsWord(win.leads)} по CRM, ${clicksWord(win.clicks)}; вывод после ${eur(p.minSpendMult * tCpa)} и ${clicksWord(p.minClicks)}).`;
}

const G1: RuleDef = {
  key: "G1", title: "Мало данных", topic: "money", what: "Пока потрачено меньше трёх целевых цен заявки или кликов меньше 100, вывода нет: только статус «Наблюдаем».",
  defaults: { minSpendMult: 3, minClicks: 100, windowDays: 14 },
  evaluate(input, p) {
    const t = input.targets.cplCents;
    if (!t) return { cards: [], watches: [] };
    const w = lastDays(input.today, p.windowDays);
    const watches: Watch[] = [];
    for (const c of input.campaigns) {
      const s = sumRows(c.days, w.from, w.to);
      if (s.spendCents <= 0) continue;
      if (!enoughData(s.spendCents, s.clicks, t, p)) watches.push({ ruleKey: "G1", objectId: c.id, objectName: c.name, text: lowDataText(c, { spendCents: s.spendCents, clicks: s.clicks, leads: sumCrm(c, w.from, w.to) }, t, p) });
    }
    return { cards: [], watches };
  },
};

// ------------------------------------------------------------------ G2 Stop-loss

const G2: RuleDef = {
  key: "G2", title: "Тратит без заявок", topic: "money", what: "Кампания потратила 3 целевые цены заявки за 14 дней и не принесла ни одной заявки в CRM (при достаточном числе кликов и подтверждённом трекинге).",
  defaults: { spendMult: 3, minClicks: 150, windowDays: 14, maxPlatformLeads: 2 },
  evaluate(input, p) {
    const t = input.targets.cplCents;
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    if (!t) return out;
    const w = lastDays(input.today, p.windowDays);
    for (const c of input.campaigns) {
      const s = sumRows(c.days, w.from, w.to), crm = sumCrm(c, w.from, w.to);
      if (s.spendCents < p.spendMult * t || s.clicks < p.minClicks || crm > 0) continue;
      if (s.leads > p.maxPlatformLeads) { // the platform sees leads, the CRM does not: a tracking problem, not a bad campaign (G8)
        out.watches.push({ ruleKey: "G2", objectId: c.id, objectName: c.name, text: `Наблюдаем: платформа насчитала ${leadsWord(s.leads)}, в CRM их нет. Проверьте форму или вебхук, кампанию не выключаем.` });
        continue;
      }
      const g = guardDecision("G2", c.tracking, input.health.level);
      if (!g.allowed) { out.watches.push({ ruleKey: "G2", objectId: c.id, objectName: c.name, text: g.watch }); continue; }
      const m = monthly(s.spendCents, p.windowDays);
      out.cards.push({
        ruleKey: "G2", ...campaignBase(c),
        title: `Выключить кампанию «${c.name}»`,
        observation: `За ${p.windowDays} дней потрачено ${eur(s.spendCents)} (${(s.spendCents / t).toFixed(1).replace(".", ",")} целевой цены заявки), заявок в CRM нет.`,
        evidence: evidence(input, c, [money(s.spendCents), { key: "clicks", label: "Кликов", value: s.clicks, unit: "count" }, { key: "leads", label: "Заявок в CRM", value: 0, unit: "count" }, { key: "target", label: "Цель цены заявки", value: t, unit: "cents", money: true }], w),
        proposal: { action: "Выключить или сменить оффер и лендинг", kind: "pause", topic: "money", risk: "Если у кампании есть заявки вне CRM (звонки), мы их не видим.", assumptions: ["Цена и объём останутся прежними."] },
        moneyEffect: { lowCents: Math.round(m * 0.6), highCents: m }, confidence: guardConfidence(c.tracking, input.health.level), urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ G3 Хуже цели

const G3: RuleDef = {
  key: "G3", title: "Цена заявки хуже цели", topic: "money", what: "Цена заявки по CRM больше двух целевых за 14 дней при трёх и более заявках и расходе от пяти целевых цен.",
  defaults: { ratio: 2, minLeads: 3, minSpendMult: 5, windowDays: 14, cutPct: 20 },
  evaluate(input, p) {
    const t = input.targets.cplCents;
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    if (!t) return out;
    const w = lastDays(input.today, p.windowDays);
    for (const c of input.campaigns) {
      const s = sumRows(c.days, w.from, w.to), crm = sumCrm(c, w.from, w.to);
      if (crm < p.minLeads || s.spendCents < p.minSpendMult * t) continue;
      const cpl = s.spendCents / crm;
      if (cpl <= p.ratio * t) continue;
      const g = guardDecision("G3", c.tracking, input.health.level);
      if (!g.allowed) { out.watches.push({ ruleKey: "G3", objectId: c.id, objectName: c.name, text: g.watch }); continue; }
      const m = monthly(s.spendCents, p.windowDays);
      out.cards.push({
        ruleKey: "G3", ...campaignBase(c),
        title: `Снизить бюджет «${c.name}» на ${p.cutPct} %`,
        observation: `Цена заявки по CRM ${eur(cpl)} при цели ${eur(t)}: в ${(cpl / t).toFixed(1).replace(".", ",")} раза дороже (${leadsWord(crm)} за ${p.windowDays} дней).`,
        evidence: evidence(input, c, [money(s.spendCents), { key: "leads", label: "Заявок в CRM", value: crm, unit: "count" }, { key: "cpl", label: "Цена заявки", value: Math.round(cpl), unit: "cents", money: true }, { key: "target", label: "Цель", value: t, unit: "cents", money: true }], w),
        proposal: { action: `Снизить бюджет на ${p.cutPct} % или поставить на паузу`, kind: "budget", topic: "money", risk: "Резкое снижение бюджета может сбросить обучение.", assumptions: ["Цена заявки не изменится."] },
        moneyEffect: { lowCents: Math.round(m * (p.cutPct / 100) * 0.5), highCents: Math.round(m * (p.cutPct / 100)) }, confidence: guardConfidence(c.tracking, input.health.level), urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ G4 Победитель

const G4: RuleDef = {
  key: "G4", title: "Кампания-победитель", topic: "money", what: "Цена заявки не выше 0,8 целевой две недели подряд при пяти и более заявках за неделю.",
  defaults: { ratio: 0.8, minLeads: 5, raisePct: 20 },
  evaluate(input, p) {
    const t = input.targets.cplCents;
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    if (!t) return out;
    const w1 = lastDays(input.today, 7), w0 = { from: dayShift(input.today, -14), to: dayShift(input.today, -8) };
    for (const c of input.campaigns) {
      const s1 = sumRows(c.days, w1.from, w1.to), s0 = sumRows(c.days, w0.from, w0.to);
      const l1 = sumCrm(c, w1.from, w1.to), l0 = sumCrm(c, w0.from, w0.to);
      if (l1 < p.minLeads || l0 < 1) continue;
      if (s1.spendCents / l1 > p.ratio * t || s0.spendCents / l0 > p.ratio * t) continue;
      if (!guardDecision("G2", c.tracking, input.health.level).allowed) continue; // the CRM numbers are only trusted where attribution is
      const cpl = s1.spendCents / l1;
      out.cards.push({
        ruleKey: "G4", ...campaignBase(c),
        title: `Поднять бюджет «${c.name}» на ${p.raisePct} %`,
        observation: `Две недели подряд цена заявки не выше ${Math.round(p.ratio * 100)} % цели: сейчас ${eur(cpl)} при цели ${eur(t)} (${leadsWord(l1)} за 7 дней).`,
        evidence: evidence(input, c, [money(s1.spendCents), { key: "leads", label: "Заявок за 7 дней", value: l1, unit: "count" }, { key: "cpl", label: "Цена заявки", value: Math.round(cpl), unit: "cents", money: true }, { key: "target", label: "Цель", value: t, unit: "cents", money: true }], { from: w0.from, to: w1.to }),
        proposal: { action: `Поднять бюджет на ${p.raisePct} % (не чаще раза в 3 дня${input.targets.dailyCapCents ? `, не выше потолка ${eur(input.targets.dailyCapCents)} в день` : ""})`, kind: "budget", topic: "money", risk: "Рост бюджета больше чем на 20 % сбрасывает обучение. Проверьте загрузку: Polar не растим при заполненных слотах.", assumptions: ["Цена заявки при росте бюджета может вырасти."] },
        moneyEffect: null, rankBaseCents: monthly(s1.spendCents, 7), confidence: guardConfidence(c.tracking, input.health.level), urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ G5 / G6 pacing of the month (business level, only with the owner's budget)

const budgetSet = (i: RuleInput) => (i.targets.monthlyBudgetCents && !i.targets.budgetAssumed ? i.targets.monthlyBudgetCents : null);

const G5: RuleDef = {
  key: "G5", title: "Недорасход", topic: "money", what: "За 3 дня потрачено меньше 60 % дневного плана вашего месячного бюджета, хотя реклама шла.",
  defaults: { share: 0.6, windowDays: 3 },
  evaluate(input, p) {
    const budget = budgetSet(input);
    if (!budget) return { cards: [], watches: [] };
    const w = lastDays(input.today, p.windowDays), w14 = lastDays(input.today, 14);
    const all = input.campaigns.flatMap((c) => c.days);
    const s = sumRows(all, w.from, w.to), s14 = sumRows(all, w14.from, w14.to);
    if (s14.spendCents <= 0) return { cards: [], watches: [] }; // nothing is running: not an underspend
    const plan = (budget / input.month.daysInMonth) * p.windowDays;
    if (s.spendCents >= p.share * plan) return { cards: [], watches: [] };
    return { watches: [], cards: [{
      ruleKey: "G5", ...businessBase(input.business),
      title: `Реклама ${BIZ_NAME[input.business]} тратит меньше плана`,
      observation: `За ${p.windowDays} дня потрачено ${eur(s.spendCents)} из ${eur(plan)} по плану (${Math.round((s.spendCents / plan) * 100)} %).`,
      evidence: evidence(input, null, [money(s.spendCents), { key: "plan", label: "План за 3 дня", value: Math.round(plan), unit: "cents", money: true }], w),
      proposal: { action: "Проверить причину в кабинете: отклонённые объявления, узкая аудитория, ставка, платёж", kind: "check", topic: "money", assumptions: ["План = ваш месячный бюджет, поделённый на дни месяца."] },
      moneyEffect: null, rankBaseCents: Math.round(budget * 0.3), confidence: "medium", urgency: "normal",
    }] };
  },
};

const G6: RuleDef = {
  key: "G6", title: "Перерасход месяца", topic: "money", what: "С начала месяца потрачено больше 110 % плана к этой дате вашего месячного бюджета.",
  defaults: { cap: 1.1, minDays: 3 },
  evaluate(input, p) {
    const budget = budgetSet(input);
    if (!budget || input.month.daysElapsed < p.minDays) return { cards: [], watches: [] };
    const planToDate = (budget * input.month.daysElapsed) / input.month.daysInMonth;
    if (input.month.spentMtdCents <= p.cap * planToDate) return { cards: [], watches: [] };
    const over = input.month.spentMtdCents - planToDate;
    return { watches: [], cards: [{
      ruleKey: "G6", ...businessBase(input.business),
      title: `Реклама ${BIZ_NAME[input.business]} перерасходует месяц`,
      observation: `К ${input.month.daysElapsed}-му числу потрачено ${eur(input.month.spentMtdCents)} при плане ${eur(planToDate)} (${Math.round((input.month.spentMtdCents / planToDate) * 100)} %).`,
      evidence: evidence(input, null, [money(input.month.spentMtdCents), { key: "plan", label: "План к дате", value: Math.round(planToDate), unit: "cents", money: true }, { key: "budget", label: "Бюджет месяца", value: budget, unit: "cents", money: true }], { from: `${input.today.slice(0, 7)}-01`, to: dayShift(input.today, -1) }),
      proposal: { action: "Снизить дневные бюджеты слабых кампаний", kind: "budget", topic: "money", risk: "Жёсткий потолок расхода платформа не гарантирует: лимит ставится в кабинете вручную." },
      moneyEffect: { lowCents: Math.round(over * 0.5), highCents: Math.round(over) }, confidence: "high", urgency: "normal",
    }] };
  },
};

// ------------------------------------------------------------------ G7 Нет показов

const G7: RuleDef = {
  key: "G7", title: "Нет показов", topic: "money", what: "Кампания показывалась в последние дни, а за вчера показов нет, хотя данные по бизнесу свежие.",
  defaults: { minPrevImpressions: 3000, prevDays: 3 },
  evaluate(input, p) {
    const yesterday = dayShift(input.today, -1);
    if (!input.lastDataDay || input.lastDataDay < yesterday) return { cards: [], watches: [] }; // the sync is stale: that is another message
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    // Freshness per platform: Google may arrive by report/script days later than Meta — no data yet is not «no impressions».
    const platformLast = new Map<string, string>();
    for (const c of input.campaigns) for (const d of c.days) if (d.date > (platformLast.get(c.platform) ?? "")) platformLast.set(c.platform, d.date);
    for (const c of input.campaigns) {
      if ((platformLast.get(c.platform) ?? "") < yesterday) continue;
      const y = sumRows(c.days, yesterday, yesterday);
      const prev = sumRows(c.days, dayShift(yesterday, -p.prevDays), dayShift(yesterday, -1));
      if (y.impressions > 0 || prev.impressions < p.minPrevImpressions) continue;
      out.cards.push({
        ruleKey: "G7", ...campaignBase(c),
        title: `Нет показов: «${c.name}»`,
        observation: `Вчера ноль показов, хотя за 3 дня до этого было ${prev.impressions}. Если вы остановили кампанию сами, нажмите «Не показывать такое».`,
        evidence: evidence(input, c, [{ key: "impr_prev", label: "Показов за 3 предыдущих дня", value: prev.impressions, unit: "count" }, { key: "impr", label: "Показов вчера", value: 0, unit: "count" }], { from: dayShift(yesterday, -p.prevDays), to: yesterday }),
        proposal: { action: "Открыть кабинет и проверить статус: отклонение, платёж, ограничение", kind: "check", topic: "money" },
        moneyEffect: null, rankBaseCents: monthly(prev.spendCents, p.prevDays), confidence: "medium", urgency: "urgent",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ G9 Аномалия CPC

const G9: RuleDef = {
  key: "G9", title: "Скачок цены клика", topic: "money", what: "Цена клика за 3 дня отличается от медианы предыдущих 14 дней на 50 % и больше. Только сообщение, без действий.",
  defaults: { deviation: 0.5, recentDays: 3, baseDays: 14, minHistoryDays: 7, minClicks: 20 },
  evaluate(input, p) {
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    const rw = lastDays(input.today, p.recentDays);
    const bw = { from: dayShift(input.today, -(p.recentDays + p.baseDays)), to: dayShift(input.today, -(p.recentDays + 1)) };
    for (const c of input.campaigns) {
      const recent = sumRows(c.days, rw.from, rw.to);
      const base = c.days.filter((d) => d.date >= bw.from && d.date <= bw.to && d.clicks > 0 && d.spendCents > 0);
      if (recent.clicks < p.minClicks || base.length < p.minHistoryDays) continue;
      const med = median(base.map((d) => d.spendCents / d.clicks));
      if (!med) continue;
      const cpc = recent.spendCents / recent.clicks, ratio = cpc / med;
      if (Math.abs(ratio - 1) < p.deviation) continue;
      out.cards.push({
        ruleKey: "G9", ...campaignBase(c),
        title: `Цена клика ${ratio > 1 ? "выросла" : "упала"}: «${c.name}»`,
        observation: `За 3 дня клик стоит ${eur(cpc)}, обычно ${eur(med)} (${ratio > 1 ? "+" : "−"}${Math.round(Math.abs(ratio - 1) * 100)} %). Ничего не меняем, просто следим.`,
        evidence: evidence(input, c, [{ key: "cpc", label: "Цена клика за 3 дня", value: Math.round(cpc), unit: "cents", money: true }, { key: "cpc_med", label: "Обычно (медиана 14 дней)", value: Math.round(med), unit: "cents", money: true }, { key: "clicks", label: "Кликов за 3 дня", value: recent.clicks, unit: "count" }], { from: bw.from, to: rw.to }),
        proposal: { action: "Ничего не менять; посмотреть, что изменилось в кабинете", kind: "info", topic: "money" },
        moneyEffect: null, rankBaseCents: Math.round(recent.spendCents * 2), confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ G12 Невозможная цель

const G12: RuleDef = {
  key: "G12", title: "Бюджет слишком мал для цели", topic: "money", what: "Недельный бюджет меньше 15 целевых цен заявки: платформе не хватит событий для обучения.",
  defaults: { mult: 15, minSpendDays: 7 },
  evaluate(input, p) {
    const t = input.targets.cplCents;
    if (!t) return { cards: [], watches: [] };
    const w = lastDays(input.today, 14);
    const all = input.campaigns.flatMap((c) => c.days);
    const s = sumRows(all, w.from, w.to);
    const owner = budgetSet(input);
    let weekly: number, basis: string;
    if (owner) { weekly = Math.round((owner * 7) / 30); basis = "ваш месячный бюджет"; }
    else if (s.days >= p.minSpendDays) { weekly = Math.round(s.spendCents / 2); basis = "фактический расход за 14 дней"; }
    else return { cards: [], watches: [] };
    if (weekly >= p.mult * t) return { cards: [], watches: [] };
    return { watches: [], cards: [{
      ruleKey: "G12", ...businessBase(input.business),
      title: `Цель ${BIZ_NAME[input.business]} не по бюджету`,
      observation: `В неделю уходит ${eur(weekly)}, а на 15 заявок по цели ${eur(t)} нужно ${eur(p.mult * t)}. Платформа не наберёт событий для обучения.`,
      evidence: evidence(input, null, [{ key: "weekly", label: "Бюджет в неделю", value: weekly, unit: "cents", money: true }, { key: "need", label: "Нужно на 15 заявок", value: p.mult * t, unit: "cents", money: true }], w, owner ? "enough" : "preliminary"),
      proposal: { action: "Оптимизировать выше по воронке (клики или переписки) или поднять бюджет", kind: "check", topic: "money", assumptions: [`Недельный бюджет: ${basis}.`] },
      moneyEffect: null, rankBaseCents: Math.round(p.mult * t * 4), confidence: owner ? "medium" : "low", urgency: "normal",
    }] };
  },
};

// ------------------------------------------------------------------ M1 Усталость креатива

const rollingCtr = (rows: { date: string; impressions: number; clicks: number }[], win: number) => {
  const byDate = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  let peak = 0;
  for (let i = 0; i + win <= byDate.length; i++) {
    const part = byDate.slice(i, i + win), im = part.reduce((a, r) => a + r.impressions, 0);
    if (im >= 300) peak = Math.max(peak, part.reduce((a, r) => a + r.clicks, 0) / im);
  }
  return peak;
};

const M1: RuleDef = {
  key: "M1", title: "Усталость креатива", topic: "creative", what: "Частота выше порога за 7 дней и кликабельность упала на 30 % и больше от пика (от 3000 показов). У Polar порог частоты ниже: город небольшой.",
  defaults: { frequency: 3, frequencyPolar: 2.5, ctrDrop: 0.3, minImpressions: 3000 },
  evaluate(input, p) {
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    const fMax = input.business === "polar" ? p.frequencyPolar : p.frequency;
    const w = lastDays(input.today, 7);
    for (const a of input.ads) {
      const rows7 = a.days.filter((d) => d.date >= w.from && d.date <= w.to);
      const im7 = rows7.reduce((x, d) => x + d.impressions, 0);
      if (im7 < p.minImpressions) continue;
      const withF = rows7.filter((d) => d.frequency != null && d.impressions > 0);
      if (!withF.length) continue;
      const freq = withF.reduce((x, d) => x + (d.frequency as number) * d.impressions, 0) / withF.reduce((x, d) => x + d.impressions, 0);
      if (freq <= fMax) continue;
      const peak = rollingCtr(a.days, 3), recentRows = a.days.filter((d) => d.date >= dayShift(input.today, -3) && d.date <= dayShift(input.today, -1));
      const rIm = recentRows.reduce((x, d) => x + d.impressions, 0);
      if (!peak || rIm < 300) continue;
      const cur = recentRows.reduce((x, d) => x + d.clicks, 0) / rIm;
      if (cur > (1 - p.ctrDrop) * peak) continue;
      const pct = (v: number) => `${(v * 100).toFixed(1).replace(".", ",")} %`;
      out.cards.push({
        ruleKey: "M1", objectPlatform: "meta", objectId: a.adId, objectName: a.adName,
        title: `Креатив «${a.adName}» устал`,
        observation: `Частота ${freq.toFixed(1).replace(".", ",")} (порог ${fMax.toFixed(1).replace(".", ",")}), кликабельность ${pct(cur)} против ${pct(peak)} на пике: люди видят это объявление слишком часто.`,
        evidence: { window: { from: dayShift(input.today, -14), to: w.to }, sufficiency: "enough", facts: [{ key: "freq", label: "Частота за 7 дней", value: Math.round(freq * 10) / 10, unit: "ratio" }, { key: "ctr", label: "Кликабельность сейчас", value: pct(cur), unit: "text" }, { key: "ctr_peak", label: "Кликабельность на пике", value: pct(peak), unit: "text" }, { key: "impr", label: "Показов за 7 дней", value: im7, unit: "count" }] },
        proposal: { action: "Сделать новый креатив: открыть пул «Под рекламу»", kind: "creative", topic: "creative", assumptions: ["Новый креатив запускается пачкой в четверг."] },
        moneyEffect: null, rankBaseCents: Math.round(rows7.reduce((x, d) => x + d.spendCents, 0) * 4), confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ M4 Фрагментация

const M4: RuleDef = {
  key: "M4", title: "Слишком много групп на малый бюджет", topic: "money", what: "В кампании больше трёх групп объявлений при расходе меньше 30 € в день: бюджет дробится, обучение не набирает события.",
  defaults: { maxAdsets: 3, dailyCents: 3000, windowDays: 7 },
  evaluate(input, p) {
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    const w = lastDays(input.today, p.windowDays);
    for (const c of input.campaigns) {
      const ads = input.ads.filter((a) => a.campaignId === c.id && a.adsetId);
      const sets = new Set(ads.filter((a) => a.days.some((d) => d.date >= w.from && d.date <= w.to && d.spendCents > 0)).map((a) => a.adsetId as string));
      const s = sumRows(c.days, w.from, w.to), perDay = s.spendCents / p.windowDays;
      if (sets.size <= p.maxAdsets || perDay >= p.dailyCents || perDay <= 0) continue;
      out.cards.push({
        ruleKey: "M4", ...campaignBase(c),
        title: `Объединить группы в «${c.name}»`,
        observation: `${sets.size} групп объявлений делят ${eur(perDay)} в день: у каждой слишком мало бюджета, чтобы учиться.`,
        evidence: evidence(input, c, [{ key: "adsets", label: "Групп с расходом", value: sets.size, unit: "count" }, { key: "perday", label: "Расход в день", value: Math.round(perDay), unit: "cents", money: true }], w),
        proposal: { action: "Объединить группы объявлений в кабинете", kind: "check", topic: "money", risk: "Объединение перезапускает обучение." },
        moneyEffect: null, rankBaseCents: monthly(s.spendCents, p.windowDays), confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ M5 Не выходит из обучения

const M5: RuleDef = {
  key: "M5", title: "Мало событий для обучения", topic: "money", what: "Меньше 10 заявок или переписок в неделю при 7 и более днях работы: платформа не выходит из обучения.",
  defaults: { minEvents: 10, minDays: 7, windowDays: 7, minSpendMult: 3, minClicks: 100 },
  evaluate(input, p) {
    const t = input.targets.cplCents;
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    if (!t) return out;
    const w = lastDays(input.today, p.windowDays), w14 = lastDays(input.today, 14);
    for (const c of input.campaigns) {
      const s14 = sumRows(c.days, w14.from, w14.to);
      if (!enoughData(s14.spendCents, s14.clicks, t, { minSpendMult: p.minSpendMult, minClicks: p.minClicks })) continue;
      if (s14.days < p.minDays) continue;
      const s = sumRows(c.days, w.from, w.to);
      if (s.leads >= p.minEvents) continue;
      out.cards.push({
        ruleKey: "M5", ...campaignBase(c),
        title: `«${c.name}» не выходит из обучения`,
        observation: `За 7 дней только ${s.leads} событий (нужно хотя бы ${p.minEvents}): платформе не на чем учиться. Бюджет не трогаем.`,
        evidence: evidence(input, c, [{ key: "events", label: "Событий за 7 дней", value: s.leads, unit: "count" }, money(s.spendCents)], w),
        proposal: { action: "Выбрать событие выше по воронке (клик, переписка) и не менять бюджет", kind: "check", topic: "money", risk: "Частые правки сбрасывают обучение." },
        moneyEffect: null, rankBaseCents: monthly(s.spendCents, p.windowDays), confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ M6 Слабое объявление в группе

const M6: RuleDef = {
  key: "M6", title: "Слабое объявление в группе", topic: "money", what: "Объявление потратило две целевые цены заявки без результата, а другие объявления группы работают (по данным платформы).",
  defaults: { spendMult: 2, windowDays: 14 },
  evaluate(input, p) {
    const t = input.targets.cplCents;
    const out: ReturnType<RuleDef["evaluate"]> = { cards: [], watches: [] };
    if (!t) return out;
    const w = lastDays(input.today, p.windowDays);
    const groups = new Map<string, typeof input.ads>();
    for (const a of input.ads) { const k = `${a.campaignId}:${a.adsetId ?? ""}`; groups.set(k, [...(groups.get(k) ?? []), a]); }
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const stat = list.map((a) => ({ a, s: sumRows(a.days, w.from, w.to) }));
      for (const x of stat) {
        if (x.s.spendCents < p.spendMult * t || x.s.leads > 0) continue;
        if (!stat.some((y) => y !== x && y.s.leads > 0)) continue;
        out.cards.push({
          ruleKey: "M6", objectPlatform: "meta", objectId: x.a.adId, objectName: x.a.adName,
          title: `Выключить объявление «${x.a.adName}»`,
          observation: `Потрачено ${eur(x.s.spendCents)} без заявок, а соседние объявления группы приносят заявки (по данным платформы).`,
          evidence: evidence(input, null, [money(x.s.spendCents), { key: "clicks", label: "Кликов", value: x.s.clicks, unit: "count" }, { key: "leads", label: "Заявок по платформе", value: 0, unit: "count" }], w),
          proposal: { action: "Выключить объявление в кабинете", kind: "pause", topic: "money", assumptions: ["Заявки считает платформа: проверьте, что форма и вебхук работают."] },
          moneyEffect: { lowCents: Math.round(monthly(x.s.spendCents, p.windowDays) * 0.5), highCents: monthly(x.s.spendCents, p.windowDays) }, confidence: "low", urgency: "normal",
        });
      }
    }
    return out;
  },
};

// M3-8: creative rules (silent unless `input.creatives` is loaded, flag `ads.creatives`)
import { CREATIVE_RULES } from "./creative";
// M6-6: tracking rules G8 / G13 / G14 (silent unless `input.tracking` is loaded, flag `ads.attribution`)
import { TRACKING_RULES } from "./tracking";
export const RULES: RuleDef[] = [G1, G2, G3, G4, G5, G6, G7, G9, G12, M1, M4, M5, M6, ...GOOGLE_RULES, ...CREATIVE_RULES, ...COMPETITOR_RULES, ...TRACKING_RULES];
export const RULE_BY_KEY = new Map(RULES.map((r) => [r.key, r]));
export const ruleDefaults = (key: string): RuleParams => ({ ...(RULE_BY_KEY.get(key)?.defaults ?? {}) });
