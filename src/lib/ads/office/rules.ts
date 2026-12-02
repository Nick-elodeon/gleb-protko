/**
 * Pure: what the numbers alone say, without a model. Used twice: as the draft every role reads (so the model starts from the checked
 * facts) and as the whole report when the model is not available (no key, budget, failure). Every action cites numbers of the facts
 * in the same rounding, so `verify.ts` accepts them.
 */
import type { Evidence, OfficeAction, OfficeFacts, OfficeReport } from "./types";

const money = (x: number | null | undefined) => (x == null ? "—" : `${x.toLocaleString("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`);
const pc = (x: number | null | undefined) => (x == null ? "—" : `${x.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} %`);
const n = (x: number | null | undefined) => (x == null ? "—" : x.toLocaleString("ru-RU", { maximumFractionDigits: 1 }));
const ev = (metric: string, value: string): Evidence => ({ metric, value });
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

type Draft = Omit<OfficeAction, "priority" | "challenge"> & { score: number };

export function ruleActions(f: OfficeFacts): OfficeAction[] {
  const out: Draft[] = [];
  const t = f.totals;
  const cpa = t.cost_per_conversion_eur;

  if (f.data_quality.missing_days_count > 0) out.push({
    score: 100, title: "Дождаться дозагрузки пропущенных дней и проверить скрипт", area: "аналитика", horizon: "сегодня", confidence: "high",
    what: "Проверьте в Google Ads → Инструменты → Скрипты, что скрипт панели запущен с расписанием «каждый час». Суточный запуск (в 4:00 по времени кабинета) сам дозагрузит последние 30 дней; для немедленной дозагрузки один раз поставьте FORCE_DAYS = 30 и запустите вручную, потом верните 0.",
    why: "Пока дни отсутствуют, все суммы и сравнения за период занижены.", evidence: [ev("дней без данных в периоде", n(f.data_quality.missing_days_count))],
    expectedEffect: "Полные цифры периода, честное сравнение.", risk: "Нет.",
  });
  if (t.clicks >= 100 && !f.data_quality.conversions_tracked) out.push({
    score: 95, title: "Настроить учёт конверсий (звонки, формы, WhatsApp)", area: "аналитика", horizon: "неделя", confidence: "high",
    what: "В кабинете нет ни одной конверсии: создайте действия-конверсии (отправка формы, клик по телефону и мессенджеру) или импортируйте заявки CRM. Без этого умные стратегии ставок работают вслепую.",
    why: "Клики есть, результатов в данных Google нет.", evidence: [ev("клики за период", n(t.clicks)), ev("конверсии Google", n(t.conversions))],
    expectedEffect: "Стратегии ставок и анализ начнут видеть результат.", risk: "Неверно настроенная конверсия хуже никакой: проверьте тестовой заявкой.",
  });
  for (const c of f.campaigns) {
    const name = String(c.name ?? "");
    const lostB = num(c.lost_budget_pct), lostR = num(c.lost_rank_pct), spend = num(c.spend_eur) ?? 0, ccpa = num(c.cost_per_conversion_eur), conv = num(c.conversions) ?? 0, share = num(c.share_of_spend_pct) ?? 0;
    if (lostB != null && lostB >= 20 && conv > 0 && (cpa == null || (ccpa != null && ccpa <= cpa))) out.push({
      score: 80 + Math.min(10, lostB / 5), title: `Кампания «${name}»: упирается в бюджет при хорошей цене конверсии`, area: "бюджет", horizon: "неделя", confidence: "medium",
      what: `Поднимите дневной бюджет кампании «${name}» на 20–30 % (или перенесите деньги из кампаний с дорогой конверсией) и через 7 дней сравните цену конверсии.`,
      why: "Google не показывает объявления часть времени из-за бюджета, хотя конверсия здесь не дороже средней.",
      evidence: [ev("потеряно показов из-за бюджета", pc(lostB)), ev("цена конверсии кампании", money(ccpa)), ev("средняя цена конверсии аккаунта", money(cpa))],
      expectedEffect: "Больше конверсий примерно по той же цене.", risk: "При росте бюджета цена конверсии может подрасти: смотрите неделю.",
    });
    if (lostR != null && lostR >= 30 && spend > 0) out.push({
      score: 60 + Math.min(10, lostR / 10), title: `Кампания «${name}»: проигрывает аукцион по рейтингу`, area: "кабинет", horizon: "неделя", confidence: "medium",
      what: "Поднимите качество: релевантнее объявления под группы ключей, лучше посадочная страница, при ручных ставках — осторожно поднимите ставку на лучшие ключи.",
      why: "Часть показов теряется из-за рейтинга (ставка × качество).", evidence: [ev("потеряно показов из-за рейтинга", pc(lostR)), ev("расход кампании", money(spend))],
      expectedEffect: "Больше показов без роста бюджета.", risk: "Подъём ставок увеличит цену клика.",
    });
    if (conv === 0 && spend >= Math.max(50, (cpa ?? 0) * 2) && f.data_quality.conversions_tracked) out.push({
      score: 75 + Math.min(10, share / 5), title: `Кампания «${name}»: расход без конверсий`, area: "кабинет", horizon: "сегодня", confidence: spend >= 100 ? "high" : "medium",
      what: `Разберите поисковые запросы и ключи кампании «${name}»: добавьте минус-слова, отключите ключи без результата; если за неделю не появится конверсий — переложите бюджет.`,
      why: "Деньги уходят, конверсий Google нет.", evidence: [ev("расход кампании", money(spend)), ev("конверсии кампании", n(conv))],
      expectedEffect: "Экономия бюджета.", risk: "Кампания может приводить звонки, которые не учтены как конверсии: сверьте с заявками CRM.",
    });
    if (ccpa != null && cpa != null && ccpa >= cpa * 2 && share >= 10) out.push({
      score: 65, title: `Кампания «${name}»: конверсия в 2+ раза дороже средней`, area: "бюджет", horizon: "неделя", confidence: "medium",
      what: "Снизьте ставки или бюджет, проверьте запросы и посадочную страницу; освободившиеся деньги — в кампании с дешёвой конверсией.",
      why: "Дорогая кампания с заметной долей расхода тянет вверх цену конверсии всего аккаунта.",
      evidence: [ev("цена конверсии кампании", money(ccpa)), ev("средняя цена конверсии", money(cpa)), ev("доля расхода", pc(share))],
      expectedEffect: "Дешевле средняя конверсия.", risk: "Если кампания приводит дорогие, но крупные заказы — сверьте с CRM.",
    });
  }
  if (f.quality.low_qs_keywords > 0 && f.quality.low_qs_spend_eur > 0 && t.spend_eur > 0 && f.quality.low_qs_spend_eur / t.spend_eur >= 0.1) out.push({
    score: 55, title: "Ключи с низким Quality Score съедают заметную часть бюджета", area: "тексты", horizon: "месяц", confidence: "medium",
    what: "Для ключей с оценкой 1–5: проверьте, что слова ключа есть в заголовке объявления и на посадочной странице; разделите группы так, чтобы в группе были близкие по смыслу ключи.",
    why: "Низкое качество поднимает цену клика.", evidence: [ev("ключей с оценкой 5 и ниже", n(f.quality.low_qs_keywords)), ev("их расход за 30 дней", money(f.quality.low_qs_spend_eur))],
    expectedEffect: "Ниже цена клика, выше позиции.", risk: "Нет.",
  });
  if (f.search_terms.waste_eur > 0) out.push({
    score: 70, title: "Добавить минус-слова по запросам без результата", area: "кабинет", horizon: "сегодня", confidence: "high",
    what: "Откройте «Поисковые запросы» в кампаниях и нажмите «Предложить минус-слово» у запросов без конверсий: изменение уйдёт на согласование, кабинет без него не меняется.",
    why: "Запросы с 15+ кликами без конверсий и заявок — прямые потери.", evidence: [ev("потрачено на такие запросы", money(f.search_terms.waste_eur)), ev("таких запросов", n(f.search_terms.waste_terms))],
    expectedEffect: "Экономия этой суммы в следующем периоде.", risk: "Не минусуйте запросы, которые приводят звонки (проверьте в CRM).",
  });
  const devs = f.breakdowns.device.filter((d) => num(d.spend_eur) != null);
  for (const d of devs) {
    const dc = num(d.cost_per_conversion_eur), sp = num(d.spend_eur) ?? 0;
    if (cpa != null && dc != null && dc >= cpa * 1.5 && t.spend_eur > 0 && sp / t.spend_eur >= 0.15) out.push({
      score: 45, title: `Устройство «${d.slice}»: конверсия заметно дороже`, area: "кабинет", horizon: "неделя", confidence: "low",
      what: "Понизьте корректировку ставки для этого устройства на 15–20 % (при ручных ставках) или проверьте посадочную страницу на нём.",
      why: "Цена конверсии на устройстве в 1,5+ раза выше средней.", evidence: [ev("цена конверсии на устройстве", money(dc)), ev("средняя", money(cpa))],
      expectedEffect: "Ниже средняя цена конверсии.", risk: "Мало конверсий — вывод может измениться.",
    });
  }
  const totalConv = t.conversions;
  if (totalConv >= 10) {
    const deadHours = f.breakdowns.hour.filter((h) => (num(h.conv) ?? 0) === 0 && t.spend_eur > 0 && (num(h.spend_eur) ?? 0) / t.spend_eur >= 0.04);
    if (deadHours.length >= 2) out.push({
      score: 40, title: "Часы с расходом без конверсий", area: "кабинет", horizon: "месяц", confidence: "low",
      what: `Проверьте расписание показов: часы ${deadHours.map((h) => h.slice).join(", ")} тратят деньги без конверсий. Снизьте ставку в эти часы, а не выключайте сразу.`,
      why: "Расход в часы без результата.", evidence: deadHours.slice(0, 3).map((h) => ev(`расход в ${h.slice}`, money(num(h.spend_eur)))),
      expectedEffect: "Небольшая экономия.", risk: "Часы с поздней конверсией (человек вернулся позже) могут выглядеть пустыми.",
    });
  }
  const ctrNow = t.ctr_pct, cpcCh = f.change_pct.cpc;
  if (cpcCh != null && cpcCh >= 25) out.push({
    score: 50, title: "Клик подорожал по сравнению с прошлым периодом", area: "кабинет", horizon: "неделя", confidence: "medium",
    what: "Проверьте, не сменилась ли стратегия ставок, нет ли нового конкурента (Аукцион → Статистика аукционов) и не упал ли Quality Score.",
    why: "Рост цены клика без роста конверсий дорожает весь поток.", evidence: [ev("изменение цены клика", pc(cpcCh)), ev("цена клика сейчас", money(t.cpc_eur))],
    expectedEffect: "Понимание причины подорожания.", risk: "Нет.",
  });
  if (ctrNow != null && ctrNow < 2 && t.impressions >= 1000) out.push({
    score: 35, title: "Низкая кликабельность: обновить тексты объявлений", area: "тексты", horizon: "неделя", confidence: "low",
    what: "Добавьте в заголовки город (Rīga / Рига), выгоду (замер бесплатно, сроки) и язык запроса: отдельные объявления на латышском и русском.",
    why: "Объявления видят, но редко нажимают.", evidence: [ev("кликабельность", pc(ctrNow)), ev("показы", n(t.impressions))],
    expectedEffect: "Больше кликов при тех же показах, лучше качество.", risk: "Нет.",
  });
  out.sort((a, b) => b.score - a.score);
  return out.map(({ score: _s, ...a }, i) => ({ ...a, priority: i + 1, challenge: "" }));
}

export function ruleSummary(f: OfficeFacts): string {
  const t = f.totals, p = f.prev;
  const parts = [`За период ${f.period.from} — ${f.period.to} расход ${money(t.spend_eur)}, кликов ${n(t.clicks)}, конверсий по данным Google ${n(t.conversions)}${t.cost_per_conversion_eur != null ? `, одна конверсия — ${money(t.cost_per_conversion_eur)}` : ""}.`];
  if (p) parts.push(`Прошлый период: расход ${money(p.spend_eur)}, конверсий ${n(p.conversions)}.`);
  if (f.crm.leads > 0) parts.push(`Заявок в CRM с названием кампании Google: ${n(f.crm.leads)}.`);
  return parts.join(" ");
}

/** The report made by the rules alone (no model): the same shape as the office's. */
export function rulesReport(f: OfficeFacts, note: string): OfficeReport {
  return {
    summary: ruleSummary(f), verdict: note, actions: ruleActions(f), unverified: [],
    dataGaps: f.data_quality.notes, disagreements: [], watch: [],
  };
}
