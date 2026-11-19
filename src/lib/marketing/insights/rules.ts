/**
 * Rule-based analysis (no AI): the summary, a note per parameter, ideas and hypotheses made from the aggregated numbers only.
 * This is the text of the block when no model is connected / over budget / the answer was rejected, so the block is never empty
 * while there is data. Pure: no database, no clock. Numbers come from the facts; thresholds are named constants.
 */
import { fmtMoney } from "@/lib/money";
import type { AnalysisSummary, BizFacts, Channel, HypothesisBody, IdeaBody, InsightFacts, ParamNote, Totals, Verdict } from "./types";

export const TH = {
  CTR_LOW: 0.01, CTR_BAD: 0.006, MIN_IMPRESSIONS: 2000, MIN_CLICKS: 30,
  RISE_WATCH: 0.2, RISE_BAD: 0.4, DROP_WATCH: 0.2,
  WASTE_MIN_CENTS: 1000, WASTE_SHARE: 0.2,
  ZERO_LEAD_MIN_CENTS: 3000, FATIGUE_DROP: 25, FATIGUE_FREQ: 2.5,
  CONCENTRATION: 0.7, CHANNEL_GAP: 1.5, FUNNEL_LEAK: 0.25, MIN_LEADS: 3,
} as const;

export const BRAND_NAME = { polar: "Polar Recovery Club", homestory: "HomeStory Riga" } as const;
export type RuleItem<T> = { fingerprint: string; business: "polar" | "homestory" | null; body: T };
export type RuleResult = { summary: AnalysisSummary; ideas: RuleItem<IdeaBody>[]; hypotheses: RuleItem<HypothesisBody>[] };

const pct = (n: number, d = 1) => `${(n * 100).toFixed(d).replace(".", ",").replace(/,0$/, "")} %`;
const change = (cur: number, prev: number | null | undefined) => (prev && prev > 0 ? (cur - prev) / prev : null);
const chgText = (c: number | null) => (c === null ? "" : Math.round(c * 100) === 0 ? "без изменений к прошлому периоду" : `${c > 0 ? "+" : ""}${Math.round(c * 100)} % к прошлому периоду`);
export const cpl = (t: Totals) => (t.leads > 0 ? Math.round(t.spendCents / t.leads) : null);
export const ctr = (t: Totals) => (t.impressions > 0 ? t.clicks / t.impressions : null);
export const cpc = (t: Totals) => (t.clicks > 0 ? Math.round(t.spendCents / t.clicks) : null);
export const hasData = (b: BizFacts) => b.cur.spendCents > 0 || b.cur.impressions > 0 || (b.funnel?.leads ?? 0) > 0;
const nm = (b: BizFacts) => BRAND_NAME[b.business];

function bizParams(b: BizFacts): ParamNote[] {
  const out: ParamNote[] = [];
  const note = (key: ParamNote["key"], verdict: Verdict, comment: string) => out.push({ key, verdict, comment: comment.slice(0, 320) });
  const c = b.cur, p = b.prev;
  const enoughClicks = c.clicks >= TH.MIN_CLICKS;

  const sc = change(c.spendCents, p?.spendCents);
  note("spend", c.spendCents > 0 ? "good" : "unknown", c.spendCents > 0 ? `Потрачено ${fmtMoney(c.spendCents)}${sc !== null ? `, ${chgText(sc)}` : ""}.` : "Расхода за период нет.");

  const lc = change(c.leads, p?.leads);
  note("leads", c.spendCents === 0 ? "unknown" : c.leads === 0 ? (c.spendCents >= TH.ZERO_LEAD_MIN_CENTS ? "bad" : "watch") : lc !== null && lc <= -TH.DROP_WATCH ? "watch" : "good",
    c.leads === 0 ? "Заявок по данным платформы нет." : `Заявок по данным платформы: ${c.leads}${lc !== null ? `, ${chgText(lc)}` : ""}.`);

  const cp = cpl(c), cpP = p ? cpl(p) : null, tgt = b.targetCplCents;
  if (cp === null) note("cpl", "unknown", "Цену заявки посчитать нельзя: заявок нет.");
  else {
    const rise = change(cp, cpP);
    const over = tgt ? cp / tgt : null;
    const v: Verdict = c.leads < TH.MIN_LEADS ? "unknown" : over !== null && over > 1.2 ? "bad" : (over !== null && over > 1) || (rise !== null && rise >= TH.RISE_WATCH) ? "watch" : "good";
    note("cpl", v, `Цена заявки ${fmtMoney(cp)}${cpP ? `, раньше ${fmtMoney(cpP)}` : ""}${tgt ? `, цель ${fmtMoney(tgt)}` : ", цель не задана"}.${c.leads < TH.MIN_LEADS ? " Заявок мало, вывод предварительный." : ""}`);
  }

  const ct = ctr(c), ctP = p ? ctr(p) : null;
  if (ct === null || c.impressions < TH.MIN_IMPRESSIONS) note("ctr", "unknown", "Показов мало: кликабельность пока ни о чём не говорит.");
  else {
    const d = change(ct, ctP);
    note("ctr", ct < TH.CTR_BAD ? "bad" : ct < TH.CTR_LOW || (d !== null && d <= -TH.DROP_WATCH) ? "watch" : "good", `CTR ${pct(ct, 2)}${ctP ? `, раньше ${pct(ctP, 2)}` : ""}; ориентир не ниже ${pct(TH.CTR_LOW, 0)}.`);
  }

  const cc = cpc(c), ccP = p ? cpc(p) : null;
  if (cc === null || !enoughClicks) note("cpc", "unknown", "Кликов мало: цена клика пока неточная.");
  else { const r = change(cc, ccP); note("cpc", r !== null && r >= TH.RISE_BAD ? "bad" : r !== null && r >= TH.RISE_WATCH ? "watch" : "good", `Цена клика ${fmtMoney(cc)}${ccP ? `, раньше ${fmtMoney(ccP)}` : ""}.`); }

  if (b.budget) {
    const spent = b.budget.spentMtdCents / b.budget.monthlyCents, elapsed = b.budget.dayOfMonth / b.budget.daysInMonth;
    const ratio = elapsed > 0 ? spent / elapsed : 1;
    note("budget", ratio > 1.15 ? "watch" : ratio < 0.6 && elapsed > 0.3 ? "watch" : "good", `С начала месяца потрачено ${fmtMoney(b.budget.spentMtdCents)} из ${fmtMoney(b.budget.monthlyCents)} (${pct(spent, 0)} бюджета за ${pct(elapsed, 0)} месяца).`);
  }

  const zero = b.campaigns.filter((x) => x.leads === 0 && x.spendCents >= zeroLimit(b));
  note("campaigns", b.campaigns.length === 0 ? "unknown" : zero.length ? "bad" : "good", b.campaigns.length === 0 ? "Кампаний с расходом нет." : zero.length ? `Кампаний с расходом и без заявок: ${zero.length}.` : `Кампаний с расходом: ${b.campaigns.length}, у каждой есть заявки или расход пока мал.`);

  const tired = b.ads.filter((a) => (a.ctrDropPct ?? 0) >= TH.FATIGUE_DROP && (a.frequency ?? 0) >= TH.FATIGUE_FREQ);
  note("creatives", b.ads.length === 0 ? "unknown" : tired.length ? "watch" : "good", b.ads.length === 0 ? "Данных по объявлениям нет." : tired.length ? `Объявлений с усталостью (CTR падает, показы одним и тем же людям): ${tired.length}.` : "Явной усталости объявлений нет.");

  if (b.terms) {
    const share = b.terms.totalCostCents > 0 ? b.terms.wasteCents / b.terms.totalCostCents : 0;
    note("search_terms", b.terms.wasteCents >= TH.WASTE_MIN_CENTS && share >= TH.WASTE_SHARE ? "bad" : b.terms.wasteCents >= TH.WASTE_MIN_CENTS ? "watch" : "good",
      `Запросов без заявок с расходом: ${b.terms.wasteTerms}, на них ушло ${fmtMoney(b.terms.wasteCents)} из ${fmtMoney(b.terms.totalCostCents)} (${pct(share, 0)}).`);
  } else note("search_terms", "unknown", "Данных по поисковым запросам Google нет.");

  if (b.content && b.content.posts > 0) {
    const r = change(b.content.reach, b.content.prevReach);
    note("content", r !== null && r <= -0.3 ? "watch" : "good", `Публикаций: ${b.content.posts}, охват ${b.content.reach}${r !== null ? `, ${chgText(r)}` : ""}.`);
  } else note("content", "unknown", "Данных по охвату публикаций за период нет.");

  if (b.funnel && b.funnel.leads > 0) {
    const share = b.funnel.results / b.funnel.leads;
    note("funnel", b.funnel.leads >= TH.MIN_LEADS && share < TH.FUNNEL_LEAK ? "watch" : "good", `Заявок в CRM ${b.funnel.leads}, дошли до ${b.business === "polar" ? "записи" : "замера"}: ${b.funnel.results}, оплатили: ${b.funnel.paid}.`);
  } else note("funnel", "unknown", "Заявок из рекламы в CRM за период нет.");
  return out;
}
const zeroLimit = (b: BizFacts) => Math.max(TH.ZERO_LEAD_MIN_CENTS, b.targetCplCents ? b.targetCplCents * 3 : 0);

const hyp = (h: Omit<HypothesisBody, "channel" | "priority"> & { channel?: Channel; priority?: HypothesisBody["priority"] }): HypothesisBody => ({ channel: "all", priority: "medium", ...h });

function bizItems(b: BizFacts): { ideas: RuleItem<IdeaBody>[]; hypotheses: RuleItem<HypothesisBody>[] } {
  const ideas: RuleItem<IdeaBody>[] = [], hs: RuleItem<HypothesisBody>[] = [];
  const idea = (key: string, body: Omit<IdeaBody, "channel" | "impact" | "effort"> & Partial<IdeaBody>) => ideas.push({ fingerprint: `rule:${key}:${b.business}`, business: b.business, body: { channel: "all", impact: "medium", effort: "medium", ...body } });
  const hypo = (key: string, body: HypothesisBody) => hs.push({ fingerprint: `rule:${key}:${b.business}`, business: b.business, body });
  const c = b.cur, p = b.prev, cp = cpl(c), cpP = p ? cpl(p) : null, ct = ctr(c), ctP = p ? ctr(p) : null, tgt = b.targetCplCents;
  const who = nm(b);

  if (!hasData(b)) {
    idea("no_data", { title: `${who}: нет данных рекламы за период`, why: "За выбранный период нет ни расхода, ни показов, поэтому анализировать нечего.", what: "Проверьте, что кабинет Meta подключён, а отчёт Google загружается скриптом (Реклама → Google). Когда данные придут, анализ заполнится сам.", channel: "all", impact: "high", effort: "low" });
    return { ideas, hypotheses: hs };
  }
  if (!tgt) idea("no_target", { title: `${who}: задайте цель по цене заявки`, why: "Без цели нельзя сказать, хорошая цена заявки или плохая: анализ сравнивает только с прошлым периодом.", what: "Откройте «Цели и бюджет» и укажите цену заявки, которую вы готовы платить.", channel: "all", impact: "medium", effort: "low" });

  // 1 cost per lead
  if (cp !== null && c.leads >= TH.MIN_LEADS && ((cpP !== null && (p?.leads ?? 0) >= TH.MIN_LEADS && cp >= cpP * (1 + TH.RISE_WATCH)) || (tgt && cp > tgt))) {
    const why = `Цена заявки ${fmtMoney(cp)}${cpP ? ` против ${fmtMoney(cpP)} в прошлом периоде` : ""}${tgt ? `, цель ${fmtMoney(tgt)}` : ""}.`;
    hypo("cpl_up", hyp({ title: `${who}: вернуть цену заявки к цели новым креативом`, hypothesis: "Если запустить 2 новых объявления с другим первым кадром и заголовком рядом с лучшим текущим, то цена заявки снизится, потому что старые объявления уже показывались своей аудитории и отвечают хуже.", why, howToTest: "Добавьте 2 новых объявления в ту же кампанию, не меняя аудиторию и бюджет, и сравните цену заявки новых и старых после равного числа показов.", metric: "Цена заявки", expectedEffect: "Цена заявки у лучшего нового объявления ниже текущей минимум на пятую часть", durationDays: 14, budgetEur: 0, channel: "meta", priority: "high" }));
  }
  // 2 low ctr
  if (ct !== null && c.impressions >= TH.MIN_IMPRESSIONS && (ct < TH.CTR_LOW || (ctP !== null && ct <= ctP * (1 - TH.DROP_WATCH)))) {
    hypo("ctr_low", hyp({ title: `${who}: поднять кликабельность другим заходом`, hypothesis: "Если заменить первый кадр и первую строку текста на конкретную выгоду для клиента, то CTR вырастет, потому что сейчас объявление мало кого останавливает в ленте.", why: `CTR ${pct(ct, 2)}${ctP ? ` против ${pct(ctP, 2)} раньше` : ""}, ориентир не ниже ${pct(TH.CTR_LOW, 0)}.`, howToTest: "Сделайте копию лучшего объявления и поменяйте только первый кадр и заголовок. Покажите обе версии одной аудитории при одинаковом бюджете.", metric: "CTR объявления", expectedEffect: "CTR новой версии выше хотя бы на четверть", durationDays: 10, budgetEur: 0, channel: "meta", priority: ct < TH.CTR_BAD ? "high" : "medium" }));
  }
  // 3 campaigns with money and no leads
  for (const x of b.campaigns.filter((k) => k.leads === 0 && k.spendCents >= zeroLimit(b)).slice(0, 2)) {
    idea(`zero_lead:${slug(x.name)}`, { title: `${who}: кампания «${x.name.slice(0, 60)}» без заявок`, why: `Кампания потратила ${fmtMoney(x.spendCents)} (${x.clicks} кликов) и не принесла ни одной заявки.`, what: "Проверьте форму заявки, посадочную страницу и аудиторию. Если причина не находится, решите вручную в кабинете: поставить на паузу или перераспределить бюджет. Система сама ничего в кабинете не меняет.", channel: /google|search|pmax|performance max/i.test(x.name) ? "google" : /meta|facebook|instagram|\bfb\b|\big\b/i.test(x.name) ? "meta" : "all", impact: "high", effort: "low" });
  }
  // 4 search terms waste
  if (b.terms && b.terms.wasteCents >= TH.WASTE_MIN_CENTS) {
    const top = b.terms.top.slice(0, 3).map((t) => `«${t.term.slice(0, 40)}»`).join(", ");
    idea("terms_waste", { title: `${who}: добавить минус-слова в Google`, why: `Запросов с расходом и без заявок: ${b.terms.wasteTerms}, на них ушло ${fmtMoney(b.terms.wasteCents)}${top ? `; самые дорогие: ${top}` : ""}.`, what: "Откройте «Google → Запросы», отметьте нерелевантные и добавьте минус-слова в кабинете вручную.", channel: "google", impact: "high", effort: "low" });
    hypo("terms_negatives", hyp({ title: `${who}: минус-слова вернут бюджет на нужные запросы`, hypothesis: "Если добавить минус-слова по запросам без заявок, то цена заявки в Google снизится, потому что деньги перестанут уходить на нерелевантные клики.", why: `Без заявок ушло ${fmtMoney(b.terms.wasteCents)} из ${fmtMoney(b.terms.totalCostCents)} на запросы.`, howToTest: "Добавьте минус-слова по списку запросов без заявок и сравните долю расхода на такие запросы и цену заявки через 2 недели.", metric: "Доля расхода на запросы без заявок", expectedEffect: "Доля расхода на пустые запросы падает минимум вдвое", durationDays: 14, budgetEur: 0, channel: "google", priority: "high" }));
  }
  // 5 creative fatigue
  const tired = b.ads.filter((a) => (a.ctrDropPct ?? 0) >= TH.FATIGUE_DROP && (a.frequency ?? 0) >= TH.FATIGUE_FREQ);
  if (tired.length) {
    const a = tired[0];
    hypo("fatigue", hyp({ title: `${who}: обновить уставшие объявления`, hypothesis: "Если заменить объявления с падающим CTR на новые варианты, то кликабельность и число заявок вернутся, потому что аудитория уже много раз видела старый креатив.", why: `Объявление «${a.name.slice(0, 50)}»: CTR упал на ${Math.round(a.ctrDropPct ?? 0)} % от пика, частота показов ${(a.frequency ?? 0).toFixed(1).replace(".", ",")}.`, howToTest: "Запустите 2 новых креатива в той же группе, старое объявление оставьте для сравнения и смотрите CTR и цену заявки.", metric: "CTR и цена заявки", expectedEffect: "CTR нового объявления на уровне пика старого", durationDays: 10, budgetEur: 0, channel: "meta", priority: "medium" }));
  }
  // 6 concentration
  const top = b.campaigns[0];
  if (top && c.spendCents > 0 && top.spendCents / c.spendCents >= TH.CONCENTRATION && b.campaigns.length >= 1 && c.leads >= TH.MIN_LEADS) {
    idea("concentration", { title: `${who}: почти весь расход в одной кампании`, why: `На кампанию «${top.name.slice(0, 50)}» приходится ${pct(top.spendCents / c.spendCents, 0)} расхода: если она просядет, останется без заявок всё направление.`, what: "Заведите вторую кампанию с другой аудиторией или другим предложением и отдайте ей небольшую часть бюджета для сравнения.", channel: "meta", impact: "medium", effort: "medium" });
  }
  // 7 channel gap
  const mc = cpl(b.byPlatform.meta), gc = cpl(b.byPlatform.google);
  if (mc && gc && b.byPlatform.meta.leads >= TH.MIN_LEADS && b.byPlatform.google.leads >= TH.MIN_LEADS && Math.max(mc, gc) / Math.min(mc, gc) >= TH.CHANNEL_GAP) {
    const cheap = mc < gc ? "Meta" : "Google", dear = mc < gc ? "Google" : "Meta";
    hypo("channel_gap", hyp({ title: `${who}: часть бюджета из ${dear} в ${cheap}`, hypothesis: `Если перенести небольшую часть бюджета из ${dear} в ${cheap}, то общее число заявок вырастет при той же сумме, потому что в ${cheap} заявка дешевле.`, why: `Цена заявки в Meta ${fmtMoney(mc)}, в Google ${fmtMoney(gc)}.`, howToTest: `Перенесите вручную около пятой части бюджета ${dear} в ${cheap} и сравните общее число заявок и цену заявки с прошлым периодом.`, metric: "Заявки на ту же сумму", expectedEffect: "Заявок больше при том же общем расходе", durationDays: 14, budgetEur: 0, channel: "all", priority: "medium" }));
  }
  // 8 funnel leak
  if (b.funnel && b.funnel.leads >= TH.MIN_LEADS && b.funnel.results / b.funnel.leads < TH.FUNNEL_LEAK) {
    const step = b.business === "polar" ? "записи" : "замера";
    hypo("funnel_leak", hyp({ title: `${who}: больше заявок доводить до ${step}`, hypothesis: `Если отвечать на новую заявку в течение 15 минут и сразу предлагать время, то доля дошедших до ${step} вырастет, потому что клиент ещё помнит о заявке.`, why: `Из ${b.funnel.leads} заявок до ${step} дошли ${b.funnel.results}.`, howToTest: "Две недели фиксируйте время первого ответа в CRM и сравните долю дошедших до записи у заявок с быстрым и медленным ответом.", metric: `Доля заявок, дошедших до ${step}`, expectedEffect: "Доля выше в полтора раза у заявок с ответом за 15 минут", durationDays: 14, budgetEur: 0, channel: "crm", priority: "high" }));
  }
  // 9 budget pace
  if (b.budget) {
    const spent = b.budget.spentMtdCents / b.budget.monthlyCents, elapsed = b.budget.dayOfMonth / b.budget.daysInMonth;
    if (elapsed > 0 && spent / elapsed > 1.15) idea("pace_over", { title: `${who}: бюджет расходуется быстрее плана`, why: `Потрачено ${pct(spent, 0)} месячного бюджета за ${pct(elapsed, 0)} месяца.`, what: "Проверьте дневные лимиты кампаний и решите вручную, хватит ли бюджета до конца месяца.", channel: "all", impact: "medium", effort: "low" });
    else if (elapsed > 0.3 && spent / elapsed < 0.6) idea("pace_under", { title: `${who}: бюджет почти не тратится`, why: `Потрачено ${pct(spent, 0)} месячного бюджета за ${pct(elapsed, 0)} месяца.`, what: "Проверьте, не остановлены ли кампании и нет ли отказов объявлений в кабинете.", channel: "all", impact: "medium", effort: "low" });
  }
  // 10 content
  if (b.content && b.content.posts > 0 && b.content.best) {
    idea("content_best", { title: `${who}: сильный формат публикаций использовать в рекламе`, why: `Лучше всего по охвату сработал формат «${b.content.best}» (охват ${b.content.reach} за период).`, what: "Возьмите лучшую публикацию этого формата как основу для нового рекламного объявления и сравните с текущими.", channel: "content", impact: "medium", effort: "medium" });
  }
  if (b.content && b.content.prevReach && b.content.reach <= b.content.prevReach * 0.7) {
    hypo("content_reach", hyp({ title: `${who}: вернуть охват публикаций`, hypothesis: "Если публиковать коротким видео 3 раза в неделю вместо картинок, то охват вырастет, потому что лента охотнее показывает видео.", why: `Охват ${b.content.reach} против ${b.content.prevReach} в прошлом периоде.`, howToTest: "Две недели публикуйте по 3 коротких видео в неделю и сравните средний охват публикации с предыдущими двумя неделями.", metric: "Средний охват публикации", expectedEffect: "Средний охват выше хотя бы на треть", durationDays: 14, budgetEur: 0, channel: "content", priority: "low" }));
  }
  // nothing flagged: one honest default test, so the block is not empty while there is data
  if (!hs.length && c.spendCents > 0) {
    hypo("default_creative", hyp({ title: `${who}: проверить новый заход в объявлении`, hypothesis: "Если показать рядом с лучшим объявлением версию с другим первым кадром, то мы узнаем, что даёт больше заявок, потому что одно и то же объявление нельзя улучшить вслепую.", why: `Расход ${fmtMoney(c.spendCents)}, заявок ${c.leads}${cp ? `, цена заявки ${fmtMoney(cp)}` : ""}: явных проблем правила не нашли, значит, растить результат можно только проверкой новых вариантов.`, howToTest: "Сделайте копию лучшего объявления, поменяйте только первый кадр, оставьте аудиторию и бюджет, сравните цену заявки.", metric: "Цена заявки", expectedEffect: "Цена заявки новой версии ниже текущей", durationDays: 14, budgetEur: 0, channel: "meta", priority: "low" }));
  }
  return { ideas, hypotheses: hs };
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9а-яё]+/giu, "-").slice(0, 40);

function bizSummaryLine(b: BizFacts): string {
  const c = b.cur, cp = cpl(c), ct = ctr(c);
  if (!hasData(b)) return `${nm(b)}: данных рекламы за период нет.`;
  const sc = change(c.spendCents, b.prev?.spendCents), lc = change(c.leads, b.prev?.leads);
  return `${nm(b)}: потрачено ${fmtMoney(c.spendCents)}${sc !== null ? ` (${chgText(sc)})` : ""}, заявок ${c.leads}${lc !== null ? ` (${chgText(lc)})` : ""}${cp ? `, цена заявки ${fmtMoney(cp)}${b.targetCplCents ? ` при цели ${fmtMoney(b.targetCplCents)}` : ""}` : ""}${ct !== null && c.impressions >= TH.MIN_IMPRESSIONS ? `, CTR ${pct(ct, 2)}` : ""}.`;
}

/** The whole rule-based analysis for a scope. For «all» (both) the per-brand notes are merged and cross-brand items are added. */
export function ruleBasedInsights(f: InsightFacts): RuleResult {
  const per = f.businesses.map((b) => ({ b, params: bizParams(b), items: bizItems(b) }));
  const lines = per.map((x) => bizSummaryLine(x.b));
  const bad = per.flatMap((x) => x.params.filter((p) => p.verdict === "bad").map((p) => `${per.length > 1 ? `${nm(x.b)}: ` : ""}${p.key}`));
  const summaryText = [...lines, bad.length ? "Есть показатели, которые требуют внимания: см. идеи и гипотезы ниже." : "Явных проблем по правилам нет."].join(" ");
  // one note per parameter: single brand → as is; both → the worse verdict wins, comments are joined with the brand name
  const order: Record<Verdict, number> = { bad: 3, watch: 2, good: 1, unknown: 0 };
  const merged = new Map<ParamNote["key"], ParamNote>();
  for (const x of per) for (const p of x.params) {
    const text = per.length > 1 ? `${nm(x.b)}: ${p.comment}` : p.comment;
    const cur = merged.get(p.key);
    merged.set(p.key, cur ? { key: p.key, verdict: order[p.verdict] > order[cur.verdict] ? p.verdict : cur.verdict, comment: `${cur.comment} ${text}`.slice(0, 320) } : { ...p, comment: text });
  }
  const ideas = per.flatMap((x) => x.items.ideas), hypotheses = per.flatMap((x) => x.items.hypotheses);
  if (per.length === 2 && per.every((x) => x.b.cur.spendCents > 0)) {
    const [a, b] = per.map((x) => x.b), sa = a.cur.spendCents, sb = b.cur.spendCents, la = a.cur.leads, lb = b.cur.leads;
    if (sa + sb > 0 && la + lb >= TH.MIN_LEADS * 2) {
      const shareA = sa / (sa + sb), leadsA = la / (la + lb);
      if (Math.abs(shareA - leadsA) >= 0.25) ideas.push({ fingerprint: "rule:split:all", business: null, body: { title: "Расход между брендами не совпадает с заявками", why: `${nm(a)} получает ${pct(shareA, 0)} расхода и даёт ${pct(leadsA, 0)} заявок; ${nm(b)} получает ${pct(1 - shareA, 0)} расхода и даёт ${pct(1 - leadsA, 0)} заявок.`, what: "Цена заявки у брендов разная по природе, поэтому сравнивайте её с целью каждого бренда, а не друг с другом. Если у одного бренда цель уже достигнута, а у другого нет, решите вручную, куда направить добавку бюджета.", channel: "all", impact: "medium", effort: "low" } });
    }
  }
  return { summary: { summary: summaryText, params: [...merged.values()] }, ideas, hypotheses };
}
