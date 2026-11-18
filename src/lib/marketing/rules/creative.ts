/**
 * Creative rules of the card engine (M3-8, MARKETING-PLAN H.2: CT1, CT2, T1, C4; `09` §5.3–5.5). Pure functions of
 * `input.creatives` (loaded only when `ads.creatives` is on): without them the rules are silent.
 *   CT1 стадия 1 (хук): a new concept spent 6–15 € with ≥ 1 500 impressions → keep or switch off by hook / CTR vs the account median.
 *   CT2 стадия 2 (заявки): a concept spent 2.5–3 × target CPL with ≥ 100 clicks → switch off (no leads, after the tracking check) / scale.
 *   T1 вывод по тегу: only ≥ 3 creatives × ≥ 1 000 impressions and no confounding, otherwise «мало данных» (a watch, not a card).
 *   C4 метки: active ads without a concept / tags → one card «разметить».
 */
import type { Candidate, RuleDef, RuleInput, Watch } from "../cards/types";
import { ctr, hookRate, median, tagSlices, type CreativeInput } from "../creative/analytics";
import { eur } from "./helpers";

const DIM_RU: Record<string, string> = { angle: "угол", hookType: "хук", character: "персонаж", langText: "язык" };
const creatives = (i: RuleInput): CreativeInput[] => (i as RuleInput & { creatives?: CreativeInput[] }).creatives ?? [];
const win = (i: RuleInput) => ({ from: i.today, to: i.today });

export const CT1: RuleDef = {
  key: "CT1", title: "Креатив: стадия 1 (хук)", topic: "creative", what: "Новый концепт потратил 6–15 € и набрал 1 500 показов: оставить на стадию 2 или выключить по хуку и кликабельности к медиане аккаунта.",
  defaults: { minSpendCents: 600, maxSpendCents: 1500, minImpressions: 1500, maxAgeDays: 21, weakRatio: 0.7 },
  evaluate(input, p) {
    const cs = creatives(input); const out = { cards: [] as Candidate[], watches: [] as Watch[] };
    const accCtr = median(cs.filter((c) => c.impressions >= 1000).map(ctr));
    for (const c of cs) {
      if (!c.active || c.ageDays > p.maxAgeDays || c.spendCents < p.minSpendCents || c.spendCents > p.maxSpendCents * 2) continue;
      if (c.impressions < p.minImpressions) { out.watches.push({ ruleKey: "CT1", objectId: c.adId, objectName: c.adName, text: `Наблюдаем креатив: ${c.impressions} показов из ${p.minImpressions}.` }); continue; }
      if (!accCtr) continue;
      const ratio = ctr(c) / accCtr;
      const weak = ratio < p.weakRatio;
      out.cards.push({
        ruleKey: "CT1", objectPlatform: "meta", objectId: c.adId, objectName: c.adName, title: weak ? `Выключить креатив «${c.adName}» после теста хука` : `Креатив «${c.adName}» прошёл стадию 1`,
        observation: `Кликабельность ${Math.round(ratio * 100)} % от медианы аккаунта при ${c.impressions} показах и расходе ${eur(c.spendCents)}.`,
        evidence: { window: win(input), sufficiency: "enough", facts: [{ key: "impr", label: "Показов", value: c.impressions, unit: "count" }, { key: "ctr_ratio", label: "Кликабельность к медиане, %", value: Math.round(ratio * 100), unit: "pct" }, { key: "spend", label: "Потрачено", value: c.spendCents, unit: "cents", money: true }] },
        proposal: weak ? { action: "Выключить объявление (стадия 1 не пройдена)", kind: "pause", topic: "creative" } : { action: "Оставить на стадию 2 (до 2,5–3 целевых цен заявки)", kind: "info", topic: "creative" },
        moneyEffect: null, confidence: "medium", urgency: "normal",
      });
    }
    return out;
  },
};

export const CT2: RuleDef = {
  key: "CT2", title: "Креатив: стадия 2 (заявки)", topic: "money", what: "Концепт потратил 2,5–3 целевые цены заявки при 100+ кликах: без заявок — выключить (после проверки трекинга), с ценой не выше цели — масштабировать.",
  defaults: { spendMult: 2.5, minClicks: 100 },
  evaluate(input, p) {
    const out = { cards: [] as Candidate[], watches: [] as Watch[] };
    const t = input.targets.cplCents; if (!t) return out;
    for (const c of creatives(input)) {
      if (!c.active || c.spendCents < p.spendMult * t) continue;
      if (c.clicks < p.minClicks) { out.watches.push({ ruleKey: "CT2", objectId: c.adId, objectName: c.adName, text: `Наблюдаем: ${c.clicks} кликов из ${p.minClicks}.` }); continue; }
      const cpl = c.leads > 0 ? c.spendCents / c.leads : null;
      if (c.leads === 0 || (cpl != null && cpl <= t)) out.cards.push({
        ruleKey: "CT2", objectPlatform: "meta", objectId: c.adId, objectName: c.adName,
        title: c.leads === 0 ? `Креатив «${c.adName}»: заявок нет после стадии 2` : `Креатив «${c.adName}» окупается: масштабировать`,
        observation: c.leads === 0 ? `Потрачено ${eur(c.spendCents)} и ${c.clicks} кликов без заявок (по данным платформы).` : `Цена заявки ${eur(Math.round(cpl!))} при цели ${eur(t)}.`,
        evidence: { window: win(input), sufficiency: "enough", facts: [{ key: "spend", label: "Потрачено", value: c.spendCents, unit: "cents", money: true }, { key: "clicks", label: "Кликов", value: c.clicks, unit: "count" }, { key: "leads", label: "Заявок по платформе", value: c.leads, unit: "count" }] },
        proposal: c.leads === 0 ? { action: "Проверить трекинг, затем выключить объявление", kind: "pause", topic: "money" } : { action: "Перенести концепт в рабочую кампанию", kind: "info", topic: "money" },
        moneyEffect: null, confidence: "low", urgency: "normal",
      });
    }
    return out;
  },
};

export const T1: RuleDef = {
  key: "T1", title: "Вывод по тегу", topic: "creative", what: "Значение тега сравнивается с медианой аккаунта только при 3+ креативах по 1 000+ показов и без смешения с другим тегом; иначе «мало данных».",
  defaults: { strong: 1.2, weak: 0.8 },
  evaluate(input, p) {
    const out = { cards: [] as Candidate[], watches: [] as Watch[] };
    for (const s of tagSlices(creatives(input))) {
      if (s.status !== "enough") { out.watches.push({ ruleKey: "T1", objectId: `${s.dim}:${s.value}`, objectName: `${DIM_RU[s.dim]} ${s.value}`, text: s.note }); continue; }
      if (s.ctrRatio == null || (s.ctrRatio < p.strong && s.ctrRatio > p.weak)) continue;
      out.cards.push({
        ruleKey: "T1", objectPlatform: "meta", objectId: `${s.dim}:${s.value}`, objectName: `${DIM_RU[s.dim]} ${s.value}`,
        title: s.ctrRatio >= p.strong ? `${DIM_RU[s.dim]} ${s.value} работает лучше медианы` : `${DIM_RU[s.dim]} ${s.value} работает хуже медианы`,
        observation: `Кликабельность ${Math.round(s.ctrRatio * 100)} % от медианы аккаунта на ${s.creatives} креативах. Урок живёт 8 недель.`,
        evidence: { window: win(input), sufficiency: "enough", facts: [{ key: "n", label: "Креативов", value: s.creatives, unit: "count" }, { key: "ratio", label: "К медиане, %", value: Math.round(s.ctrRatio * 100), unit: "pct" }] },
        proposal: { action: "Учесть в брифе недели", kind: "info", topic: "creative" }, moneyEffect: null, confidence: "low", urgency: "normal",
      });
    }
    return out;
  },
};

export const C4: RuleDef = {
  key: "C4", title: "Метки креатива", topic: "creative", what: "У активных объявлений нет связи с концептом и тегов: аналитика по тегам их не видит.",
  defaults: { min: 1 },
  evaluate(input, p) {
    const out = { cards: [] as Candidate[], watches: [] as Watch[] };
    const bare = creatives(input).filter((c) => c.active && !c.linked && c.impressions > 0);
    if (bare.length < p.min) return out;
    out.cards.push({
      ruleKey: "C4", objectPlatform: "meta", objectId: "creatives", objectName: "Креативы", title: `Разметить креативы: ${bare.length}`,
      observation: `${bare.length} активных объявлений без тегов (угол, хук, персонаж, язык). Имя по конвенции размечает их само.`,
      evidence: { window: win(input), sufficiency: "enough", facts: [{ key: "n", label: "Без меток", value: bare.length, unit: "count" }] },
      proposal: { action: "Разметить в «Креативах» или переименовать по конвенции", kind: "check", topic: "creative" }, moneyEffect: null, confidence: "high", urgency: "normal",
    });
    return out;
  },
};

export const CREATIVE_RULES = [CT1, CT2, T1, C4];
export { hookRate };
