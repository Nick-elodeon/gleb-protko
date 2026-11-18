/**
 * Google rules A1–A7 and G11 (M2-5, MARKETING-PLAN H.2). Code, not AI; the AI label of a search term only enters through the
 * validated `ads_search_terms_daily.ai_label` (A2). Pure: `evaluate(input, params)`. All cards are «check»: there is no write to the
 * cabinet in M2 (negatives, budgets and schedules are done by hand; M3 adds the buttons). Below the minimum of data: no card, a
 * «Наблюдаем» line. «Нет объёма в Keyword Planner» is never a reason to drop a keyword (D.5).
 */
import type { Candidate, CampaignInput, GoogleCampaignInput, GoogleTermInput, RuleDef, RuleInput, Watch } from "../cards/types";
import { dayShift } from "../period";
import { guardConfidence, guardDecision } from "./guards";
import { clicksWord, eur, lastDays, median, series14, sumCrm, sumRows } from "./helpers";

type Ev = Candidate["evidence"];
const gCampaign = (input: RuleInput, id: string): CampaignInput | null => input.campaigns.find((c) => c.platform === "google" && c.id === id) ?? null;
const ev = (input: RuleInput, c: CampaignInput | null, facts: Ev["facts"], window: { from: string; to: string }): Ev => ({ window, facts, sufficiency: "enough", ...(c ? { series: series14(c, input.today) } : {}) });
const money = (cents: number, label = "Потрачено", key = "spend") => ({ key, label, value: cents, unit: "cents" as const, money: true });
const pct = (x: number) => `${Math.round(x * 100)} %`;
const word = (n: number, one: string, few: string, many: string) => { const a = n % 10, b = n % 100; return `${n} ${a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many}`; };
const termsWord = (n: number) => word(n, "запрос", "запроса", "запросов");
const monthly30 = (cents: number, days: number) => (days > 0 ? Math.round((cents / days) * 30) : 0);
const BASE = { objectPlatform: "google" as const };
const examples = (ts: { term: string; costCents: number; clicks: number }[], n: number): Ev["facts"] =>
  [...ts].sort((a, b) => b.costCents - a.costCents).slice(0, n).map((t, i) => ({ key: `term${i + 1}`, label: `Запрос ${i + 1}`, value: `${t.term} (${eur(t.costCents)}, ${clicksWord(t.clicks)})`, unit: "text" as const, money: true }));

function byCampaign<T extends { campaignId: string; campaignName: string }>(xs: T[]): Map<string, { name: string; items: T[] }> {
  const m = new Map<string, { name: string; items: T[] }>();
  for (const x of xs) { const e = m.get(x.campaignId) ?? { name: x.campaignName, items: [] }; e.items.push(x); m.set(x.campaignId, e); }
  return m;
}
const sumCost = (ts: GoogleTermInput[]) => ts.reduce((a, t) => a + t.costCents, 0);
const termWindow = (input: RuleInput) => ({ from: dayShift(input.today, -30), to: dayShift(input.today, -1) });
const none = (): ReturnType<RuleDef["evaluate"]> => ({ cards: [], watches: [] });

// ------------------------------------------------------------------ A1 минус-слово по деньгам
const A1: RuleDef = {
  key: "A1", title: "Минус-слово по деньгам", topic: "money",
  what: "Поисковый запрос набрал 15 кликов или потратил 1,5 целевой цены заявки и не принёс ни заявок в CRM, ни конверсий Google за 30 дней. Нужно не меньше 30 дней данных.",
  defaults: { clicks: 15, costMult: 1.5, minDataDays: 30, maxExamples: 5 },
  evaluate(input, p) {
    const out = none(), g = input.google, t = input.targets.cplCents;
    if (!g || !g.terms.length) return out;
    const hit = (x: GoogleTermInput) => x.crmLeads === 0 && x.conversions === 0 && !x.added && x.label !== "irrelevant" && x.label !== "relevant" && (x.clicks >= p.clicks || (t !== null && x.costCents >= p.costMult * t));
    for (const [cid, { name, items }] of byCampaign(g.terms)) {
      const hits = items.filter(hit);
      if (!hits.length) continue;
      const camp = gCampaign(input, cid);
      if (g.dataDays < p.minDataDays) { out.watches.push({ ruleKey: "A1", objectId: cid, objectName: name, text: `Наблюдаем: запросы без заявок есть, но данных меньше ${p.minDataDays} дней (${g.dataDays}). Вывод позже.` }); continue; }
      const gd = guardDecision("A1", camp?.tracking ?? "unconfirmed", input.health.level);
      if (!gd.allowed) { out.watches.push({ ruleKey: "A1", objectId: cid, objectName: name, text: gd.watch }); continue; }
      const cost = sumCost(hits);
      out.cards.push({
        ruleKey: "A1", ...BASE, objectId: cid, objectName: name,
        title: `Минус-слова в «${name}»: ${termsWord(hits.length)} без заявок`,
        observation: `За 30 дней ${termsWord(hits.length)} потратили ${eur(cost)} и не принесли ни одной заявки в CRM и ни одной конверсии Google.`,
        evidence: ev(input, camp, [money(cost), { key: "count", label: "Запросов", value: hits.length, unit: "count" }, ...examples(hits, p.maxExamples)], termWindow(input)),
        proposal: { action: "Откройте «Поисковые запросы» и добавьте подходящие слова в минус-слова кампании вручную", kind: "check", topic: "money", risk: "Минус-слово блокирует показы по запросу и по всем похожим: проверьте, что оно не совпадает с вашими ключами.", assumptions: ["Заявки из звонков и мессенджеров без метки мы не видим: слово с хорошим смыслом лучше не блокировать."] },
        moneyEffect: { lowCents: Math.round(cost * 0.5), highCents: cost }, confidence: guardConfidence(camp?.tracking ?? "unconfirmed", input.health.level), urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ A2 вредный запрос (метка классификатора или человека)
const A2: RuleDef = {
  key: "A2", title: "Вредный запрос", topic: "money",
  what: "Запрос помечен «нерелевантно» (DIY, работа, бесплатно, покупка ванны, лечение): словарём, ИИ или вами. Для Polar медицинские запросы всегда в минус-слова.",
  defaults: { maxExamples: 5 },
  evaluate(input, p) {
    const out = none(), g = input.google;
    if (!g) return out;
    const hits = g.terms.filter((x) => x.label === "irrelevant" && !x.added && (x.impressions > 0 || x.clicks > 0));
    for (const [cid, { name, items }] of byCampaign(hits)) {
      const camp = gCampaign(input, cid), cost = sumCost(items);
      const reasons = [...new Set(items.map((x) => x.reason).filter(Boolean))].slice(0, 3).join("; ");
      out.cards.push({
        ruleKey: "A2", ...BASE, objectId: cid, objectName: name,
        title: `Вредные запросы в «${name}»: ${items.length}`,
        observation: `${termsWord(items.length)} не про вашу услугу${reasons ? ` (${reasons})` : ""}; потрачено ${eur(cost)}.`,
        evidence: ev(input, camp, [money(cost), { key: "count", label: "Запросов", value: items.length, unit: "count" }, ...examples(items, p.maxExamples)], termWindow(input)),
        proposal: { action: "Добавьте эти слова в минус-слова вручную (фраза), проверив список", kind: "check", topic: "money", risk: "Метка автоматическая: исправьте её в таблице запросов, если запрос на самом деле нужный.", assumptions: ["Метка выставлена словарём, ИИ или вами; ваша метка главнее."] },
        moneyEffect: cost > 0 ? { lowCents: Math.round(cost * 0.6), highCents: cost } : null, rankBaseCents: cost, confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ A3 недобор из-за бюджета
const A3: RuleDef = {
  key: "A3", title: "Недобор из-за бюджета", topic: "money",
  what: "Кампания теряет больше 20 % показов из-за бюджета, а цена заявки по CRM в цели. Нужно 14 дней данных и хотя бы одна заявка.",
  defaults: { lostIs: 0.2, days: 14, raisePct: 20 },
  evaluate(input, p) {
    const out = none(), g = input.google, t = input.targets.cplCents;
    if (!g || !t) return out;
    const w = lastDays(input.today, p.days);
    for (const gc of g.campaigns) {
      if (gc.days14 < p.days || gc.budgetLostIs14 === null || gc.budgetLostIs14 <= p.lostIs) continue;
      const camp = gCampaign(input, gc.id);
      if (!camp) continue;
      const crm = sumCrm(camp, w.from, w.to), s = sumRows(camp.days, w.from, w.to);
      if (crm < 1) continue;
      const cpl = s.spendCents / crm;
      if (cpl > t) continue;
      out.cards.push({
        ruleKey: "A3", ...BASE, objectId: gc.id, objectName: gc.name,
        title: `Поднять бюджет «${gc.name}» на ${p.raisePct} %`,
        observation: `Из-за бюджета теряется ${pct(gc.budgetLostIs14)} показов, а цена заявки ${eur(cpl)} при цели ${eur(t)}.`,
        evidence: ev(input, camp, [{ key: "lost", label: "Потеряно из-за бюджета", value: Math.round(gc.budgetLostIs14 * 100), unit: "pct" }, money(s.spendCents), { key: "cpl", label: "Цена заявки", value: Math.round(cpl), unit: "cents", money: true }, { key: "target", label: "Цель", value: t, unit: "cents", money: true }], w),
        proposal: { action: `Поднять дневной бюджет на ${p.raisePct} % в кабинете (не чаще раза в 3–7 дней)`, kind: "budget", topic: "money", risk: "Если бюджет общий для нескольких кампаний, изменится и остальное. Рост выше 20 % сбрасывает обучение.", assumptions: ["Цена заявки при росте бюджета может вырасти."] },
        moneyEffect: null, rankBaseCents: monthly30(s.spendCents, p.days), confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ A4 Smart Bidding рано
export const SMART_STRATEGIES = new Set(["TARGET_CPA", "TARGET_ROAS", "MAXIMIZE_CONVERSIONS", "MAXIMIZE_CONVERSION_VALUE"]);
const A4: RuleDef = {
  key: "A4", title: "Автоматические ставки рано", topic: "money",
  what: "Кампания на автоматической стратегии (цель по заявке, отдача, максимум конверсий) при менее чем 15 конверсиях за 30 дней. Такие рекомендации Google мы отклоняем.",
  defaults: { minConversions: 15 },
  evaluate(input, p) {
    const out = none(), g = input.google;
    if (!g) return out;
    for (const gc of g.campaigns) {
      if (!gc.bidStrategy || !SMART_STRATEGIES.has(gc.bidStrategy) || gc.channelType === "PERFORMANCE_MAX" || gc.conversions30d >= p.minConversions) continue;
      const camp = gCampaign(input, gc.id);
      out.cards.push({
        ruleKey: "A4", ...BASE, objectId: gc.id, objectName: gc.name,
        title: `«${gc.name}»: автоматические ставки при малом числе конверсий`,
        observation: `Стратегия ${gc.bidStrategy}, а конверсий за 30 дней ${gc.conversions30d} (нужно от ${p.minConversions}). Алгоритму не на чем учиться.`,
        evidence: ev(input, camp, [{ key: "conv", label: "Конверсий за 30 дней", value: gc.conversions30d, unit: "count" }, { key: "need", label: "Нужно", value: p.minConversions, unit: "count" }, { key: "strategy", label: "Стратегия", value: gc.bidStrategy, unit: "text" }], termWindow(input)),
        proposal: { action: "Не включайте целевую цену и отдачу, пока нет 15 конверсий; рекомендации Google на это отклоняйте", kind: "check", topic: "money", risk: "Смена стратегии сбрасывает обучение: решайте сами и не в пик.", assumptions: ["Конверсии Google: справочно, не заявки CRM."] },
        moneyEffect: null, rankBaseCents: camp ? sumRows(camp.days, dayShift(input.today, -28), dayShift(input.today, -1)).spendCents : 0, confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ A5 broad match
const A5: RuleDef = {
  key: "A5", title: "Широкое соответствие рано", topic: "money",
  what: "В кампании есть ключи в широком соответствии при менее чем 30 конверсиях в месяц. Предложения Google добавить broad мы отклоняем.",
  defaults: { minConversions: 30 },
  evaluate(input, p) {
    const out = none(), g = input.google;
    if (!g) return out;
    for (const gc of g.campaigns) {
      if (gc.broadKeywords <= 0 || gc.conversions30d >= p.minConversions) continue;
      const camp = gCampaign(input, gc.id);
      out.cards.push({
        ruleKey: "A5", ...BASE, objectId: gc.id, objectName: gc.name,
        title: `«${gc.name}»: широкое соответствие без достаточных данных`,
        observation: `Ключей в широком соответствии: ${gc.broadKeywords}, конверсий за 30 дней ${gc.conversions30d} (нужно от ${p.minConversions}). Бюджет уходит в случайные запросы.`,
        evidence: ev(input, camp, [{ key: "broad", label: "Ключей в broad", value: gc.broadKeywords, unit: "count" }, { key: "conv", label: "Конверсий за 30 дней", value: gc.conversions30d, unit: "count" }], termWindow(input)),
        proposal: { action: "Замените широкое соответствие на фразу или точное в кабинете и следите за поисковыми запросами", kind: "check", topic: "money", risk: "Объём показов упадёт: это ожидаемо.", assumptions: [] },
        moneyEffect: null, rankBaseCents: camp ? sumRows(camp.days, dayShift(input.today, -28), dayShift(input.today, -1)).spendCents : 0, confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

// ------------------------------------------------------------------ A6 слабые объявления
const A6: RuleDef = {
  key: "A6", title: "Слабое объявление", topic: "creative",
  what: "Кликабельность объявления ниже половины медианы группы при 500 и более показах.",
  defaults: { minImpressions: 500, ratio: 0.5 },
  evaluate(input, p) {
    const out = none(), g = input.google;
    if (!g) return out;
    const groups = new Map<string, typeof g.ads>();
    for (const a of g.ads) if (a.impressions >= p.minImpressions) groups.set(a.adGroupId, [...(groups.get(a.adGroupId) ?? []), a]);
    for (const list of groups.values()) {
      if (list.length < 2) continue;
      const med = median(list.map((a) => a.clicks / a.impressions));
      if (med === null || med <= 0) continue;
      for (const a of list) {
        const ctr = a.clicks / a.impressions;
        if (ctr >= p.ratio * med) continue;
        out.cards.push({
          ruleKey: "A6", ...BASE, objectId: a.adId, objectName: a.adName,
          title: `Слабое объявление «${a.adName}»`,
          observation: `Кликабельность ${(ctr * 100).toFixed(1).replace(".", ",")} % при медиане группы ${(med * 100).toFixed(1).replace(".", ",")} %, показов ${a.impressions}.`,
          evidence: { window: termWindow(input), sufficiency: "enough", facts: [{ key: "ctr", label: "Кликабельность, %", value: Math.round(ctr * 1000) / 10, unit: "text" }, { key: "median", label: "Медиана группы, %", value: Math.round(med * 1000) / 10, unit: "text" }, { key: "impr", label: "Показов", value: a.impressions, unit: "count" }] },
          proposal: { action: "Подготовьте новые заголовки на том же языке, что и страница; без обещаний лечения и неподтверждённых цифр", kind: "creative", topic: "creative", risk: "Новое объявление начнёт обучение заново.", assumptions: [] },
          moneyEffect: null, confidence: "low", urgency: "normal",
        });
      }
    }
    return out;
  },
};

// ------------------------------------------------------------------ A7 Auto-Apply
const A7: RuleDef = {
  key: "A7", title: "Автоприменение рекомендаций Google", topic: "money",
  what: "В аккаунте включено автоприменение рекомендаций: Google сам меняет бюджеты, ключи и объявления.",
  defaults: {},
  evaluate(input) {
    const out = none(), g = input.google;
    if (!g?.autoApply?.on) return out;
    const spend = input.campaigns.filter((c) => c.platform === "google").reduce((a, c) => a + sumRows(c.days, dayShift(input.today, -28), dayShift(input.today, -1)).spendCents, 0);
    out.cards.push({
      ruleKey: "A7", ...BASE, objectId: "autoapply", objectName: "Google Ads",
      title: "Отключите автоприменение рекомендаций Google",
      observation: `Включено видов автоприменения: ${g.autoApply.types.length}. Google может менять бюджеты, ключи и объявления без вас.`,
      evidence: { window: termWindow(input), sufficiency: "enough", facts: [{ key: "types", label: "Включено видов", value: g.autoApply.types.length, unit: "count" }, { key: "list", label: "Что включено", value: g.autoApply.types.slice(0, 6).join(", "), unit: "text" }] },
      proposal: { action: "В кабинете: «Рекомендации» → «Автоприменение» → снять все флажки", kind: "check", topic: "money", risk: "Пока включено, цифры в панели могут меняться без вашего ведома.", assumptions: [] },
      moneyEffect: null, rankBaseCents: spend, confidence: "high", urgency: "normal",
    });
    return out;
  },
};

// ------------------------------------------------------------------ G11 расписание показов
const G11: RuleDef = {
  key: "G11", title: "Расписание показов", topic: "money",
  what: "Часы суток, где цена конверсии Google выше двойной средней при 30 и более кликах. Нужно не меньше 4 недель данных. Конверсии Google справочные: проверьте по CRM.",
  defaults: { minWeeks: 4, ratio: 2, minClicks: 30, minConversions: 5 },
  evaluate(input, p) {
    const out = none(), g = input.google;
    if (!g || !g.hours.length) return out;
    const days = new Set(g.hours.map((h) => h.date));
    if (g.dataDays < p.minWeeks * 7 || days.size < p.minWeeks * 7 - 3) { out.watches.push({ ruleKey: "G11", objectId: "schedule", objectName: "Расписание", text: `Наблюдаем: для расписания показов нужно ${p.minWeeks} недели данных по часам.` }); return out; }
    const byHour = new Map<number, { spend: number; clicks: number; conv: number }>();
    let spend = 0, conv = 0;
    for (const h of g.hours) { const e = byHour.get(h.hour) ?? { spend: 0, clicks: 0, conv: 0 }; e.spend += h.spendCents; e.clicks += h.clicks; e.conv += h.conversions; byHour.set(h.hour, e); spend += h.spendCents; conv += h.conversions; }
    if (conv < p.minConversions) return out;
    const avg = spend / conv;
    const bad = [...byHour.entries()].filter(([, e]) => e.clicks >= p.minClicks && (e.conv === 0 ? e.spend > p.ratio * avg : e.spend / e.conv > p.ratio * avg)).sort((a, b) => b[1].spend - a[1].spend);
    if (!bad.length) return out;
    const sum = bad.reduce((a, [, e]) => a + e.spend, 0);
    const hoursText = bad.slice(0, 6).map(([h]) => `${String(h).padStart(2, "0")}:00`).join(", ");
    out.cards.push({
      ruleKey: "G11", ...BASE, objectId: "schedule", objectName: "Расписание показов",
      title: `Дорогие часы: ${hoursText}`,
      observation: `В эти часы конверсия Google стоит больше чем вдвое выше средней (${eur(avg)}), потрачено ${eur(sum)} за ${days.size} дней.`,
      evidence: { window: { from: [...days].sort()[0], to: [...days].sort().at(-1)! }, sufficiency: "enough", facts: [money(sum, "Потрачено в эти часы"), { key: "avg", label: "Средняя цена конверсии", value: Math.round(avg), unit: "cents", money: true }, { key: "hours", label: "Часы", value: hoursText, unit: "text" }] },
      proposal: { action: "Рассмотрите расписание показов или понижение ставок в эти часы (в кабинете, вручную)", kind: "check", topic: "money", risk: input.business === "polar" ? "Polar: учтите часы работы клуба и когда люди записываются. Заявки ночью могут быть отложенным спросом." : "Конверсии Google справочные: сверьте часы по CRM.", assumptions: ["Часы по времени кабинета."] },
      moneyEffect: { lowCents: Math.round(monthly30(sum, days.size) * 0.3), highCents: monthly30(sum, days.size) }, confidence: "low", urgency: "normal",
    });
    return out;
  },
};

export const GOOGLE_RULES: RuleDef[] = [A1, A2, A3, A4, A5, A6, A7, G11];
export type { GoogleCampaignInput, Watch };
