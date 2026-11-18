/**
 * Tracking rules (M6-6, MARKETING-PLAN G.9). Silent unless `input.tracking` is loaded (flag `ads.attribution`). Pure.
 *   G8   «по CRM»: clicks stable, CRM leads 0 for three days while the business normally has leads → «проверьте форму / вебхук», never «выключить».
 *   G13  a spending campaign leaves no touch with its id while a site is tracked → «метки не настроены» (UTM template / gp_* / auto-tagging).
 *   G14  > 40 % of the leads of 14 days without any source → «сквозная аналитика слепа».
 * R6 (spend without a business) is a reconciliation row and an owner alert, not a card (cards belong to one business).
 */
import type { Business } from "../../db/schema";
import type { RuleDef, RuleInput } from "../cards/types";
import { clicksWord, eur, lastDays, leadsWord } from "./helpers";

export type TrackingRuleInput = {
  sitesActive: number;
  /** Business-level days of the last 28: platform clicks and CRM leads (`lead_attribution`, no spam). */
  days: { date: string; clicks: number; crmLeads: number }[];
  /** Leads of 14 days and those without any source. */
  last14: { leads: number; unattributed: number };
  /** Campaigns with spend in 14 days and the count of touches carrying their id (site, messengers, Lead Ads). */
  campaigns: { platform: "meta" | "google"; id: string; name: string; clicks14: number; spend14Cents: number; touches14: number; leads14: number }[];
};

const BIZ: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };
const biz = (input: RuleInput) => ({ objectPlatform: "meta", objectId: "business", objectName: BIZ[input.business] });

const G8: RuleDef = {
  key: "G8", title: "Заявки пропали при стабильных кликах", topic: "money",
  what: "Клики идут как обычно, а в CRM нет ни одной заявки три дня подряд, хотя обычно они есть. Это похоже на сломанную форму или вебхук, а не на плохую рекламу.",
  defaults: { days: 3, minClicksPerDay: 20, stableBand: 0.4, baseDays: 11, minBaseLeads: 3 },
  evaluate(input, p) {
    const t = input.tracking;
    if (!t) return { cards: [], watches: [] };
    const last = lastDays(input.today, p.days), base = { from: lastDays(input.today, p.days + p.baseDays).from, to: lastDays(input.today, p.days + 1).to };
    const inR = (d: string, r: { from: string; to: string }) => d >= r.from && d <= r.to;
    const lastRows = t.days.filter((d) => inR(d.date, last)), baseRows = t.days.filter((d) => inR(d.date, base));
    if (lastRows.length < p.days || baseRows.length < Math.ceil(p.baseDays / 2)) return { cards: [], watches: [] };
    const crmLast = lastRows.reduce((a, d) => a + d.crmLeads, 0), crmBase = baseRows.reduce((a, d) => a + d.crmLeads, 0);
    if (crmLast > 0 || crmBase < p.minBaseLeads) return { cards: [], watches: [] };
    if (lastRows.some((d) => d.clicks < p.minClicksPerDay)) return { cards: [], watches: [] };
    const avgLast = lastRows.reduce((a, d) => a + d.clicks, 0) / lastRows.length, avgBase = baseRows.reduce((a, d) => a + d.clicks, 0) / baseRows.length;
    if (!avgBase || Math.abs(avgLast - avgBase) / avgBase > p.stableBand) return { cards: [], watches: [] };
    return {
      watches: [],
      cards: [{
        ruleKey: "G8", ...biz(input), title: "Проверьте форму заявки и вебхуки",
        observation: `${p.days} дня подряд в CRM нет заявок, хотя клики идут как обычно (около ${clicksWord(Math.round(avgLast))} в день). За предыдущие ${p.baseDays} дней было ${leadsWord(crmBase)}.`,
        evidence: { window: { from: base.from, to: last.to }, sufficiency: "enough", facts: [
          { key: "clicks", label: "Кликов в день (последние дни)", value: Math.round(avgLast), unit: "count" },
          { key: "base_leads", label: `Заявок за ${p.baseDays} дней до этого`, value: crmBase, unit: "count" },
          { key: "leads", label: "Заявок в CRM за последние дни", value: 0, unit: "count" },
        ] },
        proposal: { action: "Отправьте тестовую заявку с сайта и проверьте вебхуки Meta / Altegio. Рекламу не выключайте", kind: "tracking", topic: "money", risk: "Выключение рекламы из-за сломанной формы остановит поток заявок, когда форму починят.", assumptions: ["Заявки по телефону без «Откуда узнали?» тоже не видны."] },
        moneyEffect: null, confidence: "medium", urgency: "urgent",
      }],
    };
  },
};

const G13: RuleDef = {
  key: "G13", title: "Метки не настроены", topic: "money",
  what: "Кампания тратит и получает клики, но ни одно касание на сайте, в мессенджерах или в Lead Ads не несёт её id: в ссылках нет UTM-шаблона, gp_* или автопометки.",
  defaults: { minClicks: 50, minSpendCents: 2000, windowDays: 14 },
  evaluate(input, p) {
    const t = input.tracking;
    if (!t || t.sitesActive === 0) return { cards: [], watches: [] };
    const w = lastDays(input.today, p.windowDays);
    const cards = t.campaigns.filter((c) => c.clicks14 >= p.minClicks && c.spend14Cents >= p.minSpendCents && c.touches14 === 0 && c.leads14 === 0).map((c) => ({
      ruleKey: "G13", objectPlatform: c.platform, objectId: c.id, objectName: c.name,
      title: `Настроить метки кампании «${c.name}»`,
      observation: `За ${p.windowDays} дней ${clicksWord(c.clicks14)} и ${eur(c.spend14Cents)} расхода, но ни одно касание не несёт id кампании: заявки из неё не привязываются.`,
      evidence: { window: w, sufficiency: "enough" as const, facts: [{ key: "spend", label: "Потрачено", value: c.spend14Cents, unit: "cents" as const, money: true }, { key: "clicks", label: "Кликов", value: c.clicks14, unit: "count" as const }, { key: "touches", label: "Касаний с id кампании", value: 0, unit: "count" as const }] },
      proposal: { action: c.platform === "google" ? "Включите автопометку и шаблон отслеживания аккаунта (utm_*, gp_c={campaignid}…)" : "Добавьте в «Параметры URL» объявлений utm_* и gp_c={{campaign.id}}, gp_as={{adset.id}}, gp_ad={{ad.id}}", kind: "tracking" as const, topic: "money" as const, risk: "Без меток цена заявки этой кампании не считается по CRM.", assumptions: ["Шаблон меток — `08` §2.1, раздел «Сквозная аналитика» в инструкции."] },
      moneyEffect: null, rankBaseCents: c.spend14Cents * 2, confidence: "medium" as const, urgency: "normal" as const,
    }));
    return { cards, watches: [] };
  },
};

const G14: RuleDef = {
  key: "G14", title: "Сквозная аналитика слепа", topic: "money",
  what: "Больше 40 % заявок за 14 дней без источника: выводы о цене заявки и отдаче по кампаниям ненадёжны.",
  defaults: { share: 0.4, minLeads: 10 },
  evaluate(input, p) {
    const t = input.tracking;
    if (!t || t.last14.leads < p.minLeads) return { cards: [], watches: [] };
    const share = t.last14.unattributed / t.last14.leads;
    if (share <= p.share) return { cards: [], watches: [] };
    const w = lastDays(input.today, 14);
    return {
      watches: [],
      cards: [{
        ruleKey: "G14", ...biz(input), title: "Разметить заявки без источника",
        observation: `${Math.round(share * 100)} % заявок за 14 дней без источника (${t.last14.unattributed} из ${t.last14.leads}). Пока так, ассистент не называет отдачу и не предлагает переносить бюджет.`,
        evidence: { window: w, sufficiency: "enough", facts: [{ key: "leads", label: "Заявок", value: t.last14.leads, unit: "count" }, { key: "unattributed", label: "Без источника", value: t.last14.unattributed, unit: "count" }, { key: "share", label: "Доля без источника", value: Math.round(share * 100), unit: "pct" }] },
        proposal: { action: "Разметьте заявки на экране «Сквозная воронка» («Откуда узнали?»), проверьте форму сайта и вебхуки", kind: "tracking", topic: "money", risk: "Без разметки цена заявки по кампаниям занижена или завышена.", assumptions: ["Заявки без согласия на cookie тоже попадают сюда: это нормально, но их нужно разметить вручную."] },
        moneyEffect: null, confidence: "high", urgency: "normal",
      }],
    };
  },
};

export const TRACKING_RULES: RuleDef[] = [G8, G13, G14];
