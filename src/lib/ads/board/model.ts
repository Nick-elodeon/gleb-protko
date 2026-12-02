/**
 * «Реклама» как в Social Assist (Обзор · Креативы · Как работает · Что сделать · Предложения · Конкуренты · Новая кампания): чистая модель
 * без базы и часов. Перенос логики SA (`ads-insights`, `ads-autopilot/model|how|actions`, `ads-breakdowns`, `ads-similar-brief`) на данные панели
 * (`ads_stats_daily`, `ads_objects`, `ads_breakdowns_daily`). ОДИН бизнес за раз: цифры Polar и HomeStory никогда не складываются.
 * Правила честности SA: «результат» считается по одной цели и не смешивается; мало данных — так и пишем; диапазон цены, а не точка;
 * цифры Meta — не подтверждённые продажи.
 */

export type ResultKind = "purchase" | "lead" | "link_click";
export const RESULT_LABEL: Record<ResultKind, { one: string; many: string; cost: string }> = {
  purchase: { one: "покупка", many: "Покупки Meta", cost: "Цена покупки (по Meta)" },
  lead: { one: "заявка", many: "Заявки и переписки", cost: "Цена заявки (по Meta)" },
  link_click: { one: "переход", many: "Переходы на сайт", cost: "Цена перехода" },
};

/** One day of one ad (cents, counts). */
export type DayRow = {
  date: string; adId: string; campaignId: string; spendCents: number; impressions: number; reach: number | null; frequency: number | null;
  clicks: number; linkClicks: number; leads: number; messages: number; purchases: number; purchaseValueCents: number; landingViews: number;
};
export type ObjMeta = { id: string | null; externalId: string; level: "campaign" | "adset" | "ad"; name: string; status: string | null; parent: string | null; campaign: string | null; learning: string | null; lang: string | null; format: string | null; thumbnailUrl: string | null; title: string | null; body: string | null; dailyCents: number | null };

export type Totals = { spendCents: number; impressions: number; reach: number; clicks: number; linkClicks: number; landingViews: number; leads: number; purchases: number; purchaseValueCents: number; results: number; freqW: number };
const zero = (): Totals => ({ spendCents: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, landingViews: 0, leads: 0, purchases: 0, purchaseValueCents: 0, results: 0, freqW: 0 });

export function resultKindOf(rows: Pick<DayRow, "purchases" | "leads" | "messages">[]): ResultKind {
  if (rows.some((r) => r.purchases > 0)) return "purchase";
  if (rows.some((r) => r.leads + r.messages > 0)) return "lead";
  return "link_click";
}
export const resultOf = (r: Pick<DayRow, "purchases" | "leads" | "messages" | "linkClicks">, k: ResultKind) => (k === "purchase" ? r.purchases : k === "lead" ? r.leads + r.messages : r.linkClicks);

export function add(t: Totals, r: DayRow, k: ResultKind): Totals {
  t.spendCents += r.spendCents; t.impressions += r.impressions; t.reach += r.reach ?? 0; t.clicks += r.clicks; t.linkClicks += r.linkClicks; t.landingViews += r.landingViews;
  t.leads += r.leads + r.messages; t.purchases += r.purchases; t.purchaseValueCents += r.purchaseValueCents; t.results += resultOf(r, k);
  t.freqW += (r.frequency ?? 0) * r.impressions;
  return t;
}
export const sum = (rows: DayRow[], k: ResultKind): Totals => rows.reduce((t, r) => add(t, r, k), zero());
export const costPer = (spendCents: number, n: number): number | null => (n > 0 ? Math.round(spendCents / n) : null);
export const ctrOf = (t: Pick<Totals, "clicks" | "linkClicks" | "impressions">) => (t.impressions > 0 ? ((t.linkClicks || t.clicks) / t.impressions) * 100 : null);
export const freqOf = (t: Totals) => (t.impressions > 0 && t.freqW > 0 ? t.freqW / t.impressions : null);

// ------------------------------------------------------------------ funnel (SA «Путь от показа до покупки»)

export type FunnelStep = { key: string; label: string; value: number; pctOfStart: number; detail: string[] };
export function funnel(t: Totals, k: ResultKind, money: (c: number | null) => string): FunnelStep[] {
  if (t.impressions <= 0) return [];
  const pct = (v: number) => (v / t.impressions) * 100;
  const steps: FunnelStep[] = [
    { key: "impressions", label: "Показы", value: t.impressions, pctOfStart: 100, detail: [`Расход: ${money(t.spendCents)}`, t.reach ? `Охват: ${t.reach.toLocaleString("ru-RU")}` : "", freqOf(t) ? `Частота: ${freqOf(t)!.toFixed(2)}` : ""].filter(Boolean) },
    { key: "clicks", label: "Клики", value: t.clicks, pctOfStart: pct(t.clicks), detail: [`Кликабельность: ${(ctrOf(t) ?? 0).toFixed(2)} %`, `Цена клика: ${money(costPer(t.spendCents, t.clicks))}`] },
  ];
  const visits = t.landingViews || t.linkClicks;
  if (visits > 0) steps.push({ key: "visits", label: "Переходы на сайт", value: visits, pctOfStart: pct(visits), detail: [`Цена перехода: ${money(costPer(t.spendCents, visits))}`, t.landingViews ? "Страница загрузилась (по Meta)" : "Клики по ссылке (по Meta)"] });
  if (k === "purchase") steps.push({ key: "results", label: "Покупки Meta", value: t.purchases, pctOfStart: pct(t.purchases), detail: [`Цена покупки: ${money(costPer(t.spendCents, t.purchases))}`, t.spendCents ? `Выручка на 1 € рекламы: ${(t.purchaseValueCents / t.spendCents).toFixed(2)}` : "", "Цифры Meta, не подтверждённые продажи магазина."].filter(Boolean) });
  else if (k === "lead") steps.push({ key: "results", label: "Заявки и переписки", value: t.leads, pctOfStart: pct(t.leads), detail: [`Цена заявки: ${money(costPer(t.spendCents, t.leads))}`, "Считает Meta: заявки из форм и начатые переписки."] });
  return steps;
}
/** Log-scale height (0..1) of a funnel bar, so small steps stay visible. */
export const logHeight = (v: number, max: number) => (v <= 0 || max <= 0 ? 0.04 : Math.max(0.06, Math.log10(v + 1) / Math.log10(max + 1)));

// ------------------------------------------------------------------ comparison chips (SA «Как работает»)

export type Chip = "better" | "worse" | "average" | "thin";
export type Confidence = "high" | "medium" | "low";
export const CHIP_RU: Record<Chip, string> = { better: "Лучше среднего", worse: "Хуже среднего", average: "Как в среднем", thin: "Мало данных" };
export const CONF_RU: Record<Confidence, string> = { high: "уверенно", medium: "скорее всего", low: "пока предположение" };
/** Below this spend (cents) or this many results an object is «мало данных» — never judged. */
export const MIN_SPEND_CENTS = 1000, MIN_RESULTS = 3;

export type Judged = { externalId: string; level: "campaign" | "adset" | "ad"; name: string; t: Totals; cost: number | null; low: number | null; high: number | null; chip: Chip; confidence: Confidence; spendShare: number; resultShare: number };

/** 80 % range of the cost per result (Poisson on the count of results). */
export function costRange(spendCents: number, results: number): { low: number | null; high: number | null } {
  if (results <= 0) return { low: null, high: null };
  const d = 1.28 * Math.sqrt(results);
  return { low: Math.round(spendCents / (results + d)), high: results - d > 0.5 ? Math.round(spendCents / (results - d)) : null };
}

export function judge(list: { externalId: string; level: Judged["level"]; name: string; t: Totals }[], account: Totals): Judged[] {
  const avg = costPer(account.spendCents, account.results);
  return list.map((o) => {
    const cost = costPer(o.t.spendCents, o.t.results), r = costRange(o.t.spendCents, o.t.results);
    const confidence: Confidence = o.t.results >= 10 ? "high" : o.t.results >= 5 ? "medium" : "low";
    let chip: Chip = "thin";
    if (avg != null && o.t.spendCents >= MIN_SPEND_CENTS) {
      if (o.t.results === 0 && o.t.spendCents >= 2 * avg) chip = "worse";
      else if (o.t.results >= MIN_RESULTS && cost != null) chip = r.high != null && r.high < avg ? "better" : r.low != null && r.low > avg ? "worse" : cost <= avg * 0.8 ? "better" : cost >= avg * 1.25 ? "worse" : "average";
    }
    return { ...o, cost, ...r, chip, confidence: o.t.results === 0 && chip === "worse" ? "medium" : confidence, spendShare: account.spendCents ? o.t.spendCents / account.spendCents : 0, resultShare: account.results ? o.t.results / account.results : 0 };
  }).sort((a, b) => b.t.spendCents - a.t.spendCents);
}

// ------------------------------------------------------------------ fatigue (frequency up, CTR down, cost up between the halves)

export type Fatigue = { status: "fatigued" | "early" | "fresh"; freq: [number | null, number | null]; ctr: [number | null, number | null]; cost: [number | null, number | null] };
export function fatigue(rows: DayRow[], k: ResultKind, from: string, to: string): Fatigue {
  const mid = new Date((Date.parse(`${from}T00:00:00Z`) + Date.parse(`${to}T00:00:00Z`)) / 2).toISOString().slice(0, 10);
  const a = sum(rows.filter((r) => r.date <= mid), k), b = sum(rows.filter((r) => r.date > mid), k);
  const f: [number | null, number | null] = [freqOf(a), freqOf(b)], c: [number | null, number | null] = [ctrOf(a), ctrOf(b)], p: [number | null, number | null] = [costPer(a.spendCents, a.results), costPer(b.spendCents, b.results)];
  let n = 0;
  if (f[0] && f[1] && f[1] >= f[0] * 1.2) n++;
  if (c[0] && c[1] !== null && c[1] <= c[0] * 0.8) n++;
  if (p[0] && p[1] && p[1] >= p[0] * 1.2) n++;
  return { status: b.impressions < 1000 ? "fresh" : n >= 3 ? "fatigued" : n === 2 ? "early" : "fresh", freq: f, ctr: c, cost: p };
}

// ------------------------------------------------------------------ «Что сделать»

export type ActionKind = "pauseWorse" | "moveToWinners" | "refreshFatigued" | "learningLimited" | "fewAdSets" | "waitForData" | "fixTracking";
export type BoardAction = { key: string; kind: ActionKind; title: string; why: string; todo: string; confidence: Confidence; objectId: string | null; externalId: string | null; level: string | null; effect: string | null; score: number; brief: string | null };
const WEIGHT: Record<ActionKind, number> = { pauseWorse: 100, fixTracking: 90, refreshFatigued: 70, learningLimited: 60, moveToWinners: 55, fewAdSets: 40, waitForData: 10 };
const CF: Record<Confidence, number> = { high: 1, medium: 0.8, low: 0.5 };

export function buildActions(i: {
  k: ResultKind; account: Totals; campaigns: Judged[]; adsets: Judged[]; ads: Judged[]; meta: Map<string, ObjMeta>; fatigueByAd: Map<string, Fatigue>; money: (c: number | null) => string;
}): BoardAction[] {
  const out: BoardAction[] = [];
  const L = RESULT_LABEL[i.k];
  const avg = costPer(i.account.spendCents, i.account.results);
  const push = (a: Omit<BoardAction, "score">, involved: number) => out.push({ ...a, score: WEIGHT[a.kind] * (1 + Math.log10(1 + Math.max(0, involved / 100))) * CF[a.confidence] });
  const worseC = new Set(i.campaigns.filter((x) => x.chip === "worse").map((x) => x.externalId));
  const worseS = new Set(i.adsets.filter((x) => x.chip === "worse" && !worseC.has(i.meta.get(x.externalId)?.campaign ?? "")).map((x) => x.externalId));
  const worse = [
    ...i.campaigns.filter((x) => x.chip === "worse"), ...i.adsets.filter((x) => worseS.has(x.externalId)),
    ...i.ads.filter((x) => x.chip === "worse" && !worseS.has(i.meta.get(x.externalId)?.parent ?? "") && !worseC.has(i.meta.get(x.externalId)?.campaign ?? "")),
  ];
  for (const x of worse) {
    const m = i.meta.get(x.externalId);
    if (m?.status && /PAUSED/i.test(m.status)) continue;
    const gain = avg ? Math.max(0, Math.round(x.t.spendCents / avg - x.t.results)) : 0;
    push({ key: `pauseWorse:${x.externalId}`, kind: "pauseWorse", title: `Пауза: «${x.name.slice(0, 60)}»`, confidence: x.confidence, objectId: m?.id ?? null, externalId: x.externalId, level: x.level, brief: null,
      why: `Потрачено ${i.money(x.t.spendCents)}, ${L.many.toLowerCase()}: ${x.t.results}${x.cost ? `, ${L.one} по ${i.money(x.cost)}` : ""}. В среднем по кабинету — ${i.money(avg)}.`,
      todo: "Поставьте на паузу и отдайте эти деньги тому, что работает лучше.", effect: gain > 0 ? `Те же деньги по средней цене дали бы ещё ≈ ${gain}` : null }, x.t.spendCents);
  }
  const better = (rows: Judged[]) => rows.filter((x) => x.chip === "better" && x.resultShare > x.spendShare);
  const winners = [better(i.adsets), better(i.campaigns), better(i.ads)].find((r) => r.length) ?? [];
  for (const x of winners.slice(0, 3)) {
    const m = i.meta.get(x.externalId);
    push({ key: `moveToWinners:${x.externalId}`, kind: "moveToWinners", title: `Больше денег: «${x.name.slice(0, 60)}»`, confidence: x.confidence, objectId: m?.id ?? null, externalId: x.externalId, level: x.level, brief: null,
      why: `Берёт ${Math.round(x.spendShare * 100)} % денег и приносит ${Math.round(x.resultShare * 100)} % результатов: ${L.one} по ${i.money(x.cost)} (${x.low && x.high ? `${i.money(x.low)}–${i.money(x.high)}` : "диапазон шире"}).`,
      todo: "Поднимите бюджет на 20 % (не больше за раз, иначе сбросится обучение) — в панели это «Изменить бюджет».", effect: x.high ? `На каждые 100 € ≈ ${Math.round(10000 / x.high)}–${x.low ? Math.round(10000 / x.low) : "?"} результатов` : null }, x.t.spendCents);
  }
  for (const x of i.ads) {
    const f = i.fatigueByAd.get(x.externalId);
    if (!f || f.status === "fresh") continue;
    const m = i.meta.get(x.externalId);
    push({ key: `refreshFatigued:${x.externalId}`, kind: "refreshFatigued", title: `Устало: «${x.name.slice(0, 60)}»`, confidence: f.status === "fatigued" ? "medium" : "low", objectId: m?.id ?? null, externalId: x.externalId, level: "ad",
      why: `Частота ${f.freq[0]?.toFixed(1) ?? "—"} → ${f.freq[1]?.toFixed(1) ?? "—"}, кликабельность ${f.ctr[0]?.toFixed(2) ?? "—"} % → ${f.ctr[1]?.toFixed(2) ?? "—"} %, цена результата ${i.money(f.cost[0])} → ${i.money(f.cost[1])}.`,
      todo: "Сделайте новый креатив на ту же тему и замените этот.", effect: null, brief: similarBrief(m?.title || m?.name || x.name, m?.format ?? null) }, x.t.spendCents);
  }
  for (const x of i.adsets) {
    const m = i.meta.get(x.externalId);
    if (m?.learning !== "limited" || (m.status && /PAUSED/i.test(m.status))) continue;
    push({ key: `learningLimited:${x.externalId}`, kind: "learningLimited", title: `Обучение ограничено: «${x.name.slice(0, 60)}»`, confidence: "high", objectId: m.id, externalId: x.externalId, level: "adset", brief: null,
      why: `Meta пишет «обучение ограничено»: группе не хватает результатов в неделю (сейчас ${x.t.results} за период).`, todo: "Объедините с похожей группой, расширьте аудиторию или выберите цель, до которой ближе.", effect: null }, x.t.spendCents);
  }
  const small = i.adsets.filter((x) => x.t.spendCents < MIN_SPEND_CENTS);
  if (i.adsets.length >= 4 && small.length >= 3 && small.length * 2 >= i.adsets.length) push({ key: "fewAdSets", kind: "fewAdSets", title: "Бюджет раздроблен", confidence: "medium", objectId: null, externalId: null, level: null, brief: null,
    why: `${small.length} из ${i.adsets.length} групп потратили меньше ${i.money(MIN_SPEND_CENTS)}: каждой мало данных, чтобы Meta научилась.`, todo: "Оставьте 1–3 группы с более крупным бюджетом.", effect: null }, 0);
  if (i.k === "link_click" && i.account.spendCents >= 5000) push({ key: "fixTracking", kind: "fixTracking", title: "Meta не видит ни заявок, ни покупок", confidence: "medium", objectId: null, externalId: null, level: null, brief: null,
    why: `За период потрачено ${i.money(i.account.spendCents)}, а Meta не насчитала ни одной заявки или покупки.`, todo: "Проверьте пиксель и события сайта или лид-формы (раздел «Подключения» → отслеживание).", effect: null }, i.account.spendCents);
  const thin = i.ads.filter((x) => x.chip === "thin" && x.t.spendCents > 0);
  if (thin.length) push({ key: "waitForData", kind: "waitForData", title: `Ждём данных: ${thin.length} объявл.`, confidence: "high", objectId: null, externalId: null, level: null, brief: null,
    why: `У них меньше ${i.money(MIN_SPEND_CENTS)} или меньше ${MIN_RESULTS} результатов: судить рано.`, todo: "Ничего не трогайте, пока не наберётся данных.", effect: null }, 0);
  return out.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}

// ------------------------------------------------------------------ «Предложения»: что выигрывает (по сегментам) и что запустить

export type Segment = { value: string; spendCents: number; results: number; cost: number | null; low: number | null; high: number | null; rank: number };
export type Dimension = { key: string; label: string; segments: Segment[]; winner: string | null; clear: boolean };
export function dimension(key: string, label: string, groups: Map<string, Totals>): Dimension {
  const segs = [...groups].filter(([, t]) => t.spendCents >= MIN_SPEND_CENTS).map(([value, t]) => ({ value, spendCents: t.spendCents, results: t.results, cost: costPer(t.spendCents, t.results), ...costRange(t.spendCents, t.results), rank: 0 }))
    .sort((a, b) => (a.cost ?? Infinity) - (b.cost ?? Infinity));
  segs.forEach((s, n) => { s.rank = n + 1; });
  const comparable = segs.filter((s) => s.results >= MIN_RESULTS);
  const w = comparable[0] ?? null, second = comparable[1] ?? null;
  return { key, label, segments: segs, winner: w && comparable.length >= 2 ? w.value : null, clear: !!(w && second && w.high != null && second.low != null && w.high < second.low) };
}

/** «Сделать похожее» (SA ads-similar-brief): only the name and what is already on the card. */
export const similarBrief = (name: string, format: string | null) =>
  `Сделай ${format === "video" ? "видео" : "карусель"} в духе нашей лучшей рекламы «${name.replace(/\s+/g, " ").trim().slice(0, 120)}»: та же тема и подача, но новый текст и новые кадры.`;
